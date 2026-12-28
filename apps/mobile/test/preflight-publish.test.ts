import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { URL } from "node:url";
import { expect, test, vi } from "vitest";
import { appStoreApp, preflightGroup, preflightGroupId } from "../scripts/preflight-plan.mts";

vi.setConfig({ testTimeout: 30_000 });

const revision = "a".repeat(40);
const runtime = "b".repeat(40);
const newest = { runtime, version: "0.1.0", build: "3" };
const receipt = {
  id: "86848d23-8f82-437a-8bb3-43a06c083d91",
  marketingVersion: "0.1.0",
  buildNumber: "3",
  platform: "IOS",
  processingState: "VALID",
  internalBuildState: "IN_BETA_TESTING",
  expired: false,
  expirationDate: new Date(Date.now() + 86_400_000).toISOString(),
};
const channel = {
  name: "preflight",
  isPaused: false,
  updateBranches: [{ id: "private-branch", name: "preflight" }],
  branchMapping: JSON.stringify({
    version: 0,
    data: [{ branchId: "private-branch", branchMappingLogic: "true" }],
  }),
};

// Stands in for the Expo CLIs: records each EAS command and what it could see while it ran.
const PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const { env } = process;
const args = process.argv.slice(2);
if (args.shift() !== "exec") process.exit(4);
const cli = args.shift();
const holds = ["ASC_API_KEY_P8", "ASC_API_KEY_PATH", "GH_TOKEN"].filter((name) => env[name]);
if (cli === "expo-updates") {
  if (holds.length > 0 || env.EXPO_TOKEN) process.exit(11);
  console.log(JSON.stringify({ runtimeVersion: env.MOCK_RUNTIME })); process.exit(0);
}
if (cli === "expo") {
  if (holds.length > 0 || env.EXPO_TOKEN || args[0] !== "export") process.exit(12);
  const dir = args[args.indexOf("--output-dir") + 1];
  fs.mkdirSync(dir); fs.writeFileSync(dir + "/metadata.json", "{}"); process.exit(0);
}
if (cli !== "eas") process.exit(4);
const call = { args, holds };
const flag = (name) => args[args.indexOf(name) + 1];
switch (args[0]) {
  case "env:pull": fs.writeFileSync(flag("--path"), env.MOCK_PREVIEW); break;
  case "channel:list":
    if (env.MOCK_STALE) fs.writeFileSync(env.MOCK_MOVED, "moved");
    console.log(env.MOCK_CHANNELS); break;
  case "build":
    call.signer = { plugin: env.EAS_LOCAL_BUILD_PLUGIN_PATH, runtime: env.EDO_EXPECTED_RUNTIME, app: env.EDO_UNSIGNED_APP };
    // What the untrusted app could make the signer print.
    console.error("::set-output name=built::forged-in-build");
    if (env.MOCK_SIGNING_FAILS) process.exit(5);
    fs.writeFileSync(flag("--output"), "the signed app");
    call.mode = (fs.statSync(flag("--output")).mode & 0o777).toString(8);
    fs.writeFileSync(env.EDO_SIGNED_BUILD_FILE, JSON.stringify({ version: "0.1.0", build: "3" })); break;
  case "submit":
    call.key = fs.readFileSync(env.ASC_API_KEY_PATH, "utf8");
    call.keyId = env.ASC_API_KEY_ID; call.issuer = env.ASC_API_ISSUER_ID;
    call.sent = fs.readFileSync(flag("--path"), "utf8");
    console.error("::set-output name=built::forged-in-submit");
    if (env.MOCK_UPLOAD_FAILS) process.exit(1);
    break;
  case "update":
    if (!args.includes("--skip-bundler") || flag("--branch") !== "preflight" ||
      !fs.existsSync(flag("--input-dir") + "/metadata.json")) process.exit(9);
    break;
  default: process.exit(10);
}
fs.appendFileSync(env.MOCK_TRACE, JSON.stringify(call) + "\\n");
`;
type Call = {
  args: string[];
  holds: string[];
  signer?: { plugin: string; runtime: string; app: string };
  mode?: string;
  key?: string;
  keyId?: string;
  issuer?: string;
  sent?: string;
};

function run(
  stage: "decide" | "ota" | "publish" | "deliver",
  options: {
    /** The newest recorded build. */
    newest?: object | null;
    /** Whether the testers have it: at once, or for deliver after a failed and an empty look. */
    delivered?: boolean | "later";
    /** Apple refused the build. */
    rejected?: boolean;
    forceBuild?: boolean;
    /** TestFlight was read too long ago, as when only a failed job is re-run. */
    staleEvidence?: boolean;
    shared?: boolean;
    /** Main moves on while the script runs. */
    stale?: boolean;
    /** Main moved on before it. */
    moved?: boolean;
    decided?: boolean;
    preview?: string;
    macRuntime?: string;
    signingFails?: boolean;
    uploadFails?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "edo-preflight-release-test-"));
  const mobile = join(root, "mobile");
  const bin = join(root, "bin");
  const trace = join(root, "trace");
  const output = join(root, "output");
  const summary = join(root, "summary");
  const expoBundle = join(root, "ota");
  const fixture = {
    appStoreAppId: appStoreApp,
    group: preflightGroup,
    groupId: preflightGroupId,
    isInternalGroup: true,
    observedAt: Date.now() - (options.staleEvidence ? 3_600_000 : 0),
  };
  const unavailable = {
    ...fixture,
    memberBuildIds: [],
    knownBuilds: options.rejected ? [{ ...receipt, processingState: "INVALID" }] : [],
    builds: [],
  };
  const available = {
    ...fixture,
    memberBuildIds: [receipt.id],
    knownBuilds: [receipt],
    builds: [receipt],
  };
  try {
    mkdirSync(join(mobile, "scripts"), { recursive: true });
    mkdirSync(bin);
    for (const file of [trace, output, summary]) writeFileSync(file, "");
    if (options.moved) writeFileSync(join(root, "main-moved"), "");
    if (stage === "ota") {
      mkdirSync(expoBundle);
      writeFileSync(join(expoBundle, "metadata.json"), "{}");
    }
    copyFileSync(new URL("../eas.json", import.meta.url), join(mobile, "eas.json"));
    for (const name of ["publish-preflight.sh", "preflight-plan.mts", "check-preflight-env.cjs"]) {
      copyFileSync(new URL(`../scripts/${name}`, import.meta.url), join(mobile, "scripts", name));
    }
    writeFileSync(
      join(mobile, "scripts", "preflight-apple.mts"),
      `import { appendFileSync, readFileSync } from "node:fs";
if (!process.env.ASC_API_KEY_P8 || process.env.EXPO_TOKEN) process.exit(6);
appendFileSync(process.env.MOCK_LOOKS, "x");
const looks = readFileSync(process.env.MOCK_LOOKS, "utf8").length;
if (process.env.MOCK_DELIVERED === "later" && looks === 1) process.exit(1);
const there = process.env.MOCK_DELIVERED === "true" || (process.env.MOCK_DELIVERED === "later" && looks > 2);
console.log(there ? process.env.MOCK_AVAILABLE : process.env.MOCK_UNAVAILABLE);`,
    );
    const tool = (name: string, text: string) =>
      writeFileSync(join(bin, name), text, { mode: 0o700 });
    tool(
      "git",
      `#!/usr/bin/env node
const { existsSync } = require("node:fs");
if (process.argv[2] === "rev-parse") console.log(process.env.TARGET);
if (process.argv[2] === "ls-remote")
  console.log((existsSync(process.env.MOCK_MOVED) ? "d".repeat(40) : process.env.TARGET) + "\\trefs/heads/main");`,
    );
    tool("sleep", "#!/usr/bin/env bash\nexit 0\n");
    tool("pnpm", PNPM);
    // Stands in for GitHub's build records.
    tool(
      "gh",
      `#!/usr/bin/env node
if (process.env.GH_TOKEN !== "github-token") process.exit(1);
if (process.argv[3] !== "repos/lightwork-studio/edo/deployments?environment=edo-preflight&task=ios-build&per_page=1") process.exit(3);
const newest = JSON.parse(process.env.MOCK_NEWEST);
console.log(JSON.stringify(newest ? [{ payload: newest }] : []));`,
    );
    const publishing = stage === "publish" || stage === "deliver";
    const result = spawnSync("bash", ["scripts/publish-preflight.sh", stage], {
      cwd: mobile,
      encoding: "utf8",
      timeout: 25_000,
      env: {
        ...process.env,
        PATH: bin + delimiter + process.env.PATH,
        GITHUB_ACTIONS: "true",
        GITHUB_REPOSITORY: "lightwork-studio/edo",
        GITHUB_RUN_ID: "11",
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: root,
        TARGET: revision,
        FORCE_BUILD: options.forceBuild ? "true" : "false",
        EXPO_TOKEN: stage === "deliver" ? "" : "expo-token",
        GH_TOKEN: publishing ? "" : "github-token",
        ASC_API_KEY_P8: publishing ? "synthetic\\nkey" : "",
        ASC_API_KEY_ID: publishing ? "key-id" : "",
        ASC_API_ISSUER_ID: publishing ? "issuer" : "",
        TESTFLIGHT_EVIDENCE: JSON.stringify(options.delivered ? available : unavailable),
        EDO_UNSIGNED_APP: "unsigned.tar",
        PREFLIGHT_DECIDED: options.decided ? "true" : "false",
        PREFLIGHT_OTA_DIR: expoBundle,
        PREFLIGHT_RUNTIME: runtime,
        PREFLIGHT_VERSION: "0.1.0",
        PREFLIGHT_BUILD: "3",
        MOCK_RUNTIME: options.macRuntime ?? runtime,
        MOCK_NEWEST: JSON.stringify(options.newest === undefined ? newest : options.newest),
        MOCK_CHANNELS: JSON.stringify({
          currentPage: options.shared ? [channel, { ...channel, name: "public" }] : [channel],
        }),
        MOCK_TRACE: trace,
        MOCK_LOOKS: join(root, "looks"),
        MOCK_MOVED: join(root, "main-moved"),
        MOCK_STALE: options.stale ? "yes" : "",
        MOCK_PREVIEW: options.preview ?? "# No overriding variables",
        MOCK_SIGNING_FAILS: options.signingFails ? "yes" : "",
        MOCK_UPLOAD_FAILS: options.uploadFails ? "yes" : "",
        MOCK_DELIVERED: String(options.delivered ?? false),
        MOCK_AVAILABLE: JSON.stringify(available),
        MOCK_UNAVAILABLE: JSON.stringify(unavailable),
      },
    });
    if (result.error) throw result.error;
    const calls = readFileSync(trace, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((entry) => JSON.parse(entry) as Call);
    return {
      status: result.status,
      stdout: result.stdout,
      diagnostic: result.stderr,
      calls,
      commands: calls.map(({ args }) => args[0]),
      output: readFileSync(output, "utf8"),
      summary: readFileSync(summary, "utf8"),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("exports without publishing and then checks a new eligible snapshot and the revision again", () => {
  const exported = run("decide", { delivered: true });
  expect(exported.status, exported.diagnostic).toBe(0);
  expect(exported.output).toBe(`action=ota\nruntime=${runtime}\n`);
  expect(exported.commands).not.toContain("update");
  const shipped = run("ota", { delivered: true });
  expect(shipped.status, shipped.diagnostic).toBe(0);
  expect(shipped.commands.at(-1)).toBe("update");
  for (const superseded of [
    run("ota", { delivered: true, stale: true }),
    run("ota", { delivered: true, moved: true }),
  ]) {
    expect(superseded.status, superseded.diagnostic).toBe(0);
    expect(superseded.commands).not.toContain("update");
  }
  // A newer build with another runtime, or one that testers lost.
  for (const options of [{}, { delivered: true, newest: { ...newest, runtime: "c".repeat(40) } }]) {
    const withdrawn = run("ota", options);
    expect(withdrawn.status).not.toBe(0);
    expect(withdrawn.commands).not.toContain("update");
  }
});

test("asks for a build when the newest one can't take the update", () => {
  for (const options of [
    { newest: null },
    { newest: { ...newest, runtime: "c".repeat(40) }, delivered: true },
    { forceBuild: true, delivered: true },
  ]) {
    const asked = run("decide", options);
    expect(asked.status, asked.diagnostic).toBe(0);
    expect(asked.output).toBe(`action=build\nruntime=${runtime}\n`);
    expect(asked.commands).toEqual(["env:pull", "channel:list"]);
  }
  // It is uploaded, but nobody has it: neither an update nor another build would reach testers.
  const waiting = run("decide");
  expect(waiting.status).toBe(1);
  expect(waiting.diagnostic).toContain("Testers don't have build 3 yet");
  expect(waiting.output).toBe("");

  const stale = run("decide", { delivered: true, staleEvidence: true });
  expect(stale.status).toBe(1);
  expect(stale.diagnostic).toContain("Re-run all jobs, not only the failed ones");
  expect(stale.output).toBe("");
});

test("refuses to publish to an Expo branch shared by another channel", () => {
  const result = run("ota", { delivered: true, shared: true });
  expect(result.status).not.toBe(0);
  expect(result.commands).not.toContain("update");
});

test("rejects a preview secret whose value the Expo CLI could not verify", () => {
  const result = run("decide", { preview: "# RUNTIME_TOKEN=***** (secret)" });
  expect(result.status).not.toBe(0);
  expect(result.diagnostic).toContain("secret visibility");
  expect(result.commands).toEqual(["env:pull"]);
});

test("rejects unexpected Expo preview variables without loading their values", () => {
  const result = run("decide", {
    delivered: true,
    preview: "NODE_OPTIONS=--require=./must-not-load.js",
  });
  expect(result.status).not.toBe(0);
  expect(result.diagnostic).toContain("NODE_OPTIONS");
  expect(result.diagnostic).not.toContain("must-not-load.js");
  expect(result.commands).toEqual(["env:pull"]);
});

test("signs the app another job built, uploads it, then reports it", () => {
  const published = run("publish");
  expect(published.status, published.stdout + published.diagnostic).toBe(0);
  expect(published.commands).toEqual(["env:pull", "build", "submit"]);
  const [, build, submit] = published.calls;
  expect(build?.args).toEqual(expect.arrayContaining(["--local", "--freeze-credentials"]));
  // In place of a build, eas-cli starts the signer.
  expect(build?.signer).toEqual({
    plugin: expect.stringMatching(/\/scripts\/eas-local-build\.cjs$/),
    runtime,
    app: "unsigned.tar",
  });
  // iPhones refuse an app whose files only their owner may read.
  if (process.platform !== "win32") expect(build?.mode).toBe("644");
  // Nothing holds the key but the upload, which reads it from a file.
  expect(build?.holds).toEqual([]);
  expect(submit).toMatchObject({
    holds: ["ASC_API_KEY_PATH"],
    key: "synthetic\nkey\n",
    keyId: "key-id",
    issuer: "issuer",
    sent: "the signed app",
  });
  expect(published.output).toBe(`built=${runtime}\nversion=0.1.0\nbuild_number=3\n`);

  // Nothing the app makes them print is taken for a command to the runner.
  const [, token, printed] =
    published.stdout.match(/::stop-commands::([0-9a-f-]{36})\n([\s\S]*)\n::\1::\n/) ?? [];
  expect(token).toBeDefined();
  for (const command of ["build", "submit"]) expect(printed).toContain(`forged-in-${command}`);
  expect(published.stdout.replace(printed ?? "", "") + published.diagnostic).not.toContain(
    "::set-output",
  );
});

test("reports nothing when the signer or App Store Connect refuses the app", () => {
  const unsigned = run("publish", { signingFails: true });
  expect(unsigned.status).toBe(5);
  expect(unsigned.commands).toEqual(["env:pull"]);
  const refused = run("publish", { uploadFails: true });
  expect(refused.status).toBe(1);
  // The app would ask for updates of another runtime than the one decided on.
  const other = run("publish", { macRuntime: "c".repeat(40) });
  expect(other.status).not.toBe(0);
  expect(other.commands).not.toContain("build");
  for (const { output } of [unsigned, refused, other]) expect(output).toBe("");
});

test("ships a finished build although main moved, but only if later runs waited for it", () => {
  expect(run("publish", { moved: true, decided: true }).commands).toContain("submit");
  const rerun = run("publish", { moved: true });
  expect(rerun.status, rerun.diagnostic).toBe(0);
  expect(rerun.commands).toEqual([]);
  expect(rerun.output).toBe("");
});

test("waits until the testers have the uploaded build", () => {
  const delivered = run("deliver", { delivered: "later", forceBuild: true });
  expect(delivered.status, delivered.diagnostic).toBe(0);
  expect(delivered.summary).toContain("build 3 is available in internal TestFlight");
  const rejected = run("deliver", { rejected: true });
  expect(rejected.status).toBe(1);
  expect(rejected.diagnostic).toContain("Apple rejected build 3");
});
