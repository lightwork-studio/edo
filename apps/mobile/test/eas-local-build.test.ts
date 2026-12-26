import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);
const require = createRequire(import.meta.url);
const fromEas = createRequire(require.resolve("eas-cli/package.json"));

const credentials = {
  provisioningProfileBase64: "cHJvZmlsZQ==",
  distributionCertificate: { dataBase64: "", password: "" },
};
const jobWith = (buildCredentials: Record<string, unknown>) => ({
  job: {
    platform: "ios",
    secrets: { buildCredentials },
    version: { buildNumber: "42" },
    updates: { channel: "preflight" },
  },
  metadata: { buildProfile: "preflight" },
});

const config = {
  version: "1.2.3",
  ios: { bundleIdentifier: "studio.lightwork.edo", entitlements: { health: true } },
};

// A copy of the script with an Expo CLI that prints the config above, and a signer that only records
// what it was asked to sign.
let work: string;
let script: string;
const started = () => existsSync(join(work, "started"));
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "edo-local-build-"));
  script = join(work, "scripts", "eas-local-build.cjs");
  cpSync(new URL("scripts/eas-local-build.cjs", mobile), script);
  const expo = join(work, "node_modules", "expo", "bin");
  mkdirSync(expo, { recursive: true });
  writeFileSync(
    join(expo, "cli.js"),
    `if (process.argv.slice(2).join(" ") !== "config --type introspect --json") process.exit(2);
console.log(${JSON.stringify(JSON.stringify(config))});`,
  );
  writeFileSync(
    join(work, "scripts", "sign-app.cjs"),
    `exports.signApp = (request) => {
  if (process.env.TEST_SIGN_FAILS) throw new Error("The build's version is 1\\n::set-output name=built::x");
  const secrets = ["EXPO_TOKEN", "EAS_LOCAL_BUILD_PLUGIN_INPUT"].filter((name) => process.env[name]);
  require("node:fs").writeFileSync(${JSON.stringify(join(work, "started"))}, JSON.stringify({ ...request, secrets }));
};`,
  );
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const signed = () => join(work, "signed.json");
const publishing = () => ({
  EXPO_TOKEN: "expo-token",
  EDO_UNSIGNED_APP: "app.tar",
  EDO_EXPECTED_RUNTIME: "native-runtime",
  EDO_SIGNED_BUILD_FILE: signed(),
  EAS_LOCAL_BUILD_ARTIFACT_PATH: "Edo.ipa",
});
const build = (input: unknown, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...publishing(),
      EAS_LOCAL_BUILD_PLUGIN_INPUT: Buffer.from(JSON.stringify(input)).toString("base64"),
      ...env,
    },
  });

it("signs the one app EAS has credentials for, and says which build it is", () => {
  const job = jobWith({ EdoPreflight: credentials });
  const allowed = build(job);
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(JSON.parse(readFileSync(signed(), "utf8"))).toEqual({ version: "1.2.3", build: "42" });
  // What the app must be comes from this commit and this job, never from the app itself.
  expect(JSON.parse(readFileSync(join(work, "started"), "utf8"))).toEqual({
    archive: "app.tar",
    ipa: "Edo.ipa",
    credentials,
    entitlements: { health: true },
    buildNumber: "42",
    expected: {
      bundleId: "studio.lightwork.edo",
      version: "1.2.3",
      channel: "preflight",
      runtime: "native-runtime",
    },
    secrets: [],
  });
  rmSync(join(work, "started"));
  rmSync(signed());

  for (const [input, message] of [
    // An extension would need a signature of its own, which the signer doesn't make.
    [jobWith({ EdoPreflight: credentials, Share: credentials }), "for EdoPreflight, Share, not"],
    [jobWith({}), "for no app, not for one app"],
    [{ ...job, job: { ...job.job, platform: "android" } }, "for android, not ios"],
  ] as const) {
    const refused = build(input);
    expect(refused.status, message).toBe(1);
    expect(refused.stderr).toContain(message);
    expect(started(), message).toBe(false);
  }
  const unnamed = build(job, { EDO_UNSIGNED_APP: "" });
  expect(unnamed.status).toBe(1);
  expect(unnamed.stderr).toContain("names no app to sign");
  // eas-cli must see the failure, or the release would go on to upload.
  const failed = build(job, { TEST_SIGN_FAILS: "1" });
  expect(failed.status).toBe(1);
  expect(existsSync(signed())).toBe(false);
  // The app can't start a line of its own with it.
  expect(failed.stderr).toContain("The build's version is 1?::set-output name=built::x");
});

// Fails if eas-cli starts the build another way or hands the job over differently.
it.skipIf(process.platform === "win32")("signs the job the installed eas-cli hands over", () => {
  const local = fromEas.resolve("./build/build/local.js");
  const { job, metadata } = jobWith({ EdoPreflight: credentials });
  const options = { verbose: true, artifactPath: "/tmp/named-by-output.ipa" };
  const call = `require(${JSON.stringify(local)}).runLocalBuildAsync(${JSON.stringify(job)}, ${JSON.stringify(metadata)}, ${JSON.stringify(options)}, {}).catch(() => process.exit(1))`;
  const run = (env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["-e", call], {
      encoding: "utf8",
      env: { ...process.env, ...publishing(), EAS_LOCAL_BUILD_PLUGIN_PATH: script, ...env },
    });
  const refused = run({ TEST_SIGN_FAILS: "1" });
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Refusing to sign: The build's version is 1");

  const allowed = run();
  expect(allowed.status, allowed.stderr).toBe(0);
  const { ipa } = JSON.parse(readFileSync(join(work, "started"), "utf8"));
  expect(ipa).toBe("/tmp/named-by-output.ipa");
});

// The signature grants what this command says, so a change here changes what the app may do.
it("reads the bundle ID and entitlements from the app config after its plugins ran", {
  timeout: 60_000,
}, () => {
  const { env } = JSON.parse(readFileSync(new URL("eas.json", mobile), "utf8")).build.preflight;
  const run = spawnSync(
    process.execPath,
    [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
    { cwd: fileURLToPath(mobile), encoding: "utf8", env: { ...process.env, ...env } },
  );
  expect(run.status, run.stderr).toBe(0);
  const { ios, extra } = JSON.parse(run.stdout);
  expect(ios.bundleIdentifier).toBe("studio.lightwork.edo");
  expect(ios.entitlements).toEqual({});
  // An extension would need credentials and a signature of its own.
  expect(extra.eas.build).toBeUndefined();
});

it("can be started by eas-cli", () => {
  const mode = spawnSync("git", ["ls-files", "-s", "scripts/eas-local-build.cjs"], {
    cwd: fileURLToPath(mobile),
    encoding: "utf8",
  });
  // eas-cli starts it directly, so it must be executable.
  expect(mode.stdout).toMatch(/^100755 /);
});
