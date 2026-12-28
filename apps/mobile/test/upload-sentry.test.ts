import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, expect, it, test } from "vitest";

const checker = fileURLToPath(new URL("../scripts/check-sentry-files.cjs", import.meta.url));
const uploader = fileURLToPath(new URL("../scripts/upload-sentry.sh", import.meta.url));
const hash = "fac9aa0dc70077c0235103ef25885a04";

let folder = "";
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = "";
});

/** A folder holding the given files, as a downloaded artifact would. */
function files(paths: string[]) {
  folder = mkdtempSync(join(tmpdir(), "edo-sentry-"));
  const root = join(folder, "files");
  for (const path of paths) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "{}");
  }
  mkdirSync(root, { recursive: true });
  return root;
}

const check = (kind: string, root: string) =>
  spawnSync(process.execPath, [checker, kind, root], { encoding: "utf8" });

const build = [
  "main.jsbundle",
  "main.jsbundle.map",
  "dSYMs/Edo Preflight.app.dSYM/Contents/Info.plist",
  "dSYMs/Edo Preflight.app.dSYM/Contents/Resources/DWARF/Edo Preflight",
  "dSYMs/Edo Preflight.app.dSYM/Contents/Resources/Relocations/aarch64/Edo Preflight.yml",
  "dSYMs/hermes.framework.dSYM/Contents/Resources/DWARF/hermes",
];
const ota = [
  "metadata.json",
  "assets/1088420ab3bd4c8a104f1c9d83f4246b",
  `_expo/static/js/ios/index-${hash}.hbc`,
  `_expo/static/js/ios/index-${hash}.hbc.map`,
];

test("takes what the build and the update export write", () => {
  expect(check("build", files(build)).status).toBe(0);
  rmSync(folder, { recursive: true, force: true });
  expect(check("build", files(build.slice(2))).status).toBe(0);
  rmSync(folder, { recursive: true, force: true });
  expect(check("ota", files(ota)).status).toBe(0);
});

test("refuses other names, half a pair and a second bundle, without quoting them", () => {
  for (const [kind, paths] of [
    ["build", [...build, "notes.txt"]],
    ["build", [...build, "main.jsbundle.extra"]],
    ["build", [...build, "dSYMs/Edo.app.dSYM/Contents/Resources/run.sh"]],
    ["build", ["main.jsbundle"]],
    ["ota", [...ota, "_expo/static/js/ios/index-00000000000000000000000000000000.hbc"]],
    ["ota", ota.slice(0, 3)],
    ["other", build],
  ] as const) {
    const result = check(kind, files([...paths]));
    expect(result.status, paths.join()).toBe(1);
    expect(result.stderr).not.toMatch(/notes|run\.sh|extra|index-0/);
    rmSync(folder, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("refuses more files or data than a release has", () => {
  const assets = Array.from(
    { length: 5001 },
    (_, index) => `assets/${index.toString(16).padStart(32, "0")}`,
  );
  const many = check("ota", files([...ota, ...assets]));
  expect(many.status).toBe(1);
  expect(many.stderr).toContain("the update's assets: more files than a release has.");
  rmSync(folder, { recursive: true, force: true });
  // A sparse file: over the limit without writing it.
  const root = files(build);
  truncateSync(join(root, "main.jsbundle"), 2 * 1024 ** 3 + 1);
  const big = check("build", root);
  expect(big.status).toBe(1);
  expect(big.stderr).toContain("the bundle and its map: more data than a release has.");
});

it.skipIf(process.platform === "win32")("refuses a link, even to an allowed name", () => {
  const root = files(build.slice(2));
  symlinkSync("/etc/passwd", join(root, "main.jsbundle.map"));
  writeFileSync(join(root, "main.jsbundle"), "{}");
  expect(check("build", root).status).toBe(1);
});

/** Runs the upload with a `timeout` on PATH that records the CLI's arguments instead. */
function upload(args: string[], env: Record<string, string> = {}) {
  const bin = join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "timeout"),
    `#!/bin/bash\nshift 3\nprintf '%s\\n' "$*" >> "${join(folder, "calls")}"\n`,
  );
  chmodSync(join(bin, "timeout"), 0o755);
  const summary = join(folder, "summary");
  const result = spawnSync("/bin/bash", [uploader, ...args], {
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      GITHUB_STEP_SUMMARY: summary,
      SENTRY_AUTH_TOKEN: "a-token",
      ...env,
    },
  });
  const read = (name: string) => {
    try {
      return readFileSync(join(folder, name), "utf8");
    } catch {
      return "";
    }
  };
  return { ...result, calls: read("calls"), summary: read("summary") };
}

it.skipIf(process.platform === "win32")(
  "uploads the bundle with its map and the dSYMs, taking no runner commands meanwhile",
  () => {
    const root = files(build);
    const result = upload(["build", root, "/Users/runner/work/edo/edo"]);
    expect(result.status).toBe(0);
    expect(result.calls).toBe(
      `sourcemaps upload --debug-id-reference --strip-prefix /Users/runner/work/edo/edo ` +
        `${root}/main.jsbundle ${root}/main.jsbundle.map\n` +
        `debug-files upload ${root}/dSYMs\n`,
    );
    const token = result.stdout.match(/^::stop-commands::(.+)$/m)?.[1];
    expect(token).toBeTruthy();
    expect(result.stdout.trimEnd().endsWith(`::${token}::`)).toBe(true);
  },
);

it.skipIf(process.platform === "win32")("uploads an update's bundle with its map", () => {
  const root = files(ota);
  const bundle = `${root}/_expo/static/js/ios/index-${hash}.hbc`;
  writeFileSync(`${bundle}.map`, JSON.stringify({ version: 3, debugId: "8a7d9c3e" }));
  const result = upload(["ota", root]);
  expect(result.calls).toBe(`sourcemaps upload --debug-id-reference ${bundle} ${bundle}.map\n`);
  // Expo's export writes only debugId: write both, like Sentry's copy-debugid.js.
  expect(JSON.parse(readFileSync(`${bundle}.map`, "utf8"))).toMatchObject({
    debugId: "8a7d9c3e",
    debug_id: "8a7d9c3e",
  });
});

it.skipIf(process.platform === "win32")(
  "never fails a release: bad files, no files or no token only leave a note",
  () => {
    const root = files([...build, "unexpected"]);
    const refused = upload(["build", root, "/Users/runner/work/edo/edo"]);
    expect(refused.status).toBe(0);
    expect(refused.calls).toBe("");
    expect(refused.summary).toContain(
      "Nothing went to Sentry: the check refused the build's files: a file has a name the job doesn't write.",
    );

    const missing = upload(["build", join(folder, "nothing")]);
    expect(missing.status).toBe(0);
    expect(missing.summary).toContain("left no files");

    const untokened = upload(["build", root], { SENTRY_AUTH_TOKEN: "" });
    expect(untokened.status).toBe(0);
    expect(untokened.calls).toBe("");
    // A warning on the run's page as well as the summary, before the runner stops taking commands.
    expect(untokened.stdout).toBe(
      "::warning::SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry.\n",
    );
    expect(untokened.summary).toContain("SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry.");
  },
);
