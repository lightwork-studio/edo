import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const revision = "a".repeat(40);
const runtime = "b".repeat(40);
const runId = "101";
const info = "Payload/Edo Preflight.app/Info.plist";
const expo = "Payload/Edo Preflight.app/Expo.plist";
const fingerprint = "Payload/Edo Preflight.app/EXUpdates.bundle/fingerprint";
const fixture = {
  [info]: {
    CFBundleIdentifier: "studio.lightwork.edo",
    DTPlatformName: "iphoneos",
    CFBundleShortVersionString: "0.1.0",
    CFBundleVersion: "8",
  },
  [expo]: {
    EXUpdatesURL: "https://u.expo.dev/fd9dba15-d0b8-4594-a2b0-aed4cc0a0b7a",
    EXUpdatesRequestHeaders: { "expo-channel-name": "preflight" },
    EXUpdatesRuntimeVersion: runtime,
  },
};

function describeArchive(entries: Record<string, object | string>) {
  const root = mkdtempSync(join(tmpdir(), "edo-preflight-ipa-test-"));
  const bin = join(root, "bin");
  const ipa = join(root, "test.ipa");
  const archive = JSON.stringify(entries);
  try {
    mkdirSync(bin);
    writeFileSync(ipa, archive);
    writeFileSync(
      join(bin, "unzip"),
      String.raw`#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const [command, first, second] = process.argv.slice(2);
if (command === "-Z" && first === "-1") {
  console.log(Object.keys(JSON.parse(readFileSync(second, "utf8"))).join("\n"));
} else if (command === "-p") {
  const value = JSON.parse(readFileSync(first, "utf8"))[second];
  process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
} else {
  process.exit(2);
}
`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(bin, "plutil"),
      `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const [action, key, format, expectFlag, type, noNewline, output, destination, file] = process.argv.slice(2);
if (action !== "-extract" || format !== "raw" || expectFlag !== "-expect" || type !== "string" ||
    noNewline !== "-n" || output !== "-o" || destination !== "-") process.exit(2);
let value = JSON.parse(readFileSync(file, "utf8"));
for (const segment of key.split(".")) value = value?.[segment];
if (typeof value !== "string") process.exit(1);
process.stdout.write(value);
`,
      { mode: 0o700 },
    );
    const script = fileURLToPath(new URL("../scripts/describe-preflight-ipa.sh", import.meta.url));
    const result = spawnSync("bash", [script, ipa, revision, runtime, runId], {
      encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: root, PATH: bin + delimiter + process.env.PATH },
      timeout: 20_000,
    });
    if (result.error) throw result.error;
    return { ...result, digest: createHash("sha256").update(archive).digest("hex") };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

test("describes the exact packaged iOS app, update configuration and archive digest", () => {
  const result = describeArchive(fixture);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    revision,
    runtime,
    runId,
    archiveSha256: result.digest,
    marketingVersion: "0.1.0",
    buildNumber: "8",
  });
});

const fingerprintPolicy = {
  ...fixture,
  [expo]: { ...fixture[expo], EXUpdatesRuntimeVersion: "file:fingerprint" },
};

test("resolves Expo's packaged fingerprint file byte for byte", () => {
  const correct = describeArchive({ ...fingerprintPolicy, [fingerprint]: runtime });
  expect(correct.status, correct.stderr).toBe(0);
}, 15_000);

test.each([
  fingerprintPolicy,
  { ...fingerprintPolicy, [fingerprint]: revision },
  { ...fingerprintPolicy, [fingerprint]: `${runtime}\n` },
])(
  "rejects a missing or different packaged fingerprint",
  (entries) => {
    const invalid = describeArchive(entries);
    expect(invalid.status).not.toBe(0);
    expect(invalid.stdout).toBe("");
  },
  15_000,
);

test.each([
  { ...fixture, "Payload/Other+.app/Info.plist": fixture[info] },
  { ...fixture, [info]: { ...fixture[info], CFBundleIdentifier: "other.app" } },
  { ...fixture, [info]: { ...fixture[info], DTPlatformName: "iphonesimulator" } },
  { ...fixture, [expo]: { ...fixture[expo], EXUpdatesURL: "https://unexpected.test" } },
  {
    ...fixture,
    [expo]: { ...fixture[expo], EXUpdatesRequestHeaders: { "expo-channel-name": "production" } },
  },
  {
    ...fixture,
    [expo]: { ...fixture[expo], EXUpdatesRequestHeaders: { "expo-channel-name": "preflight\n" } },
  },
  { ...fixture, [expo]: { ...fixture[expo], EXUpdatesRuntimeVersion: revision } },
  { ...fixture, [expo]: { ...fixture[expo], EXUpdatesRuntimeVersion: `${runtime}\n` } },
])("rejects a conflicting app or updates configuration", (entries) => {
  const result = describeArchive(entries);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe("");
});
