import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { URL } from "node:url";
import { expect, test, vi } from "vitest";
import { appStoreApp, preflightGroup, preflightGroupId } from "../scripts/preflight-delivery.mts";

vi.setConfig({ testTimeout: 30_000 });

const revision = "a".repeat(40);
const runtime = "b".repeat(40);
const buildId = "719fd3d0-36c3-4a54-8015-febf597839a8";
const localSubmissionId = "339c33ef-18de-442e-8619-cbad7df21a0c";
const expoProject = "fd9dba15-d0b8-4594-a2b0-aed4cc0a0b7a";
const signedBuild = {
  id: buildId,
  app: { id: expoProject },
  appIdentifier: "studio.lightwork.edo",
  appVersion: "0.1.0",
  appBuildVersion: "3",
  gitCommitHash: revision,
  buildProfile: "preflight",
  platform: "IOS",
  distribution: "STORE",
  isForIosSimulator: false,
  status: "FINISHED",
  runtime: { version: runtime },
  updateChannel: { name: "preflight" },
};
const submission = {
  app: { id: expoProject },
  iosConfig: { ascAppIdentifier: appStoreApp },
  platform: "IOS",
  status: "FINISHED",
  submittedBuild: { id: buildId },
};
const localSubmission = { ...submission, id: localSubmissionId, submittedBuild: null };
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
const localArchive = {
  revision,
  runtime,
  runId: "11",
  marketingVersion: receipt.marketingVersion,
  buildNumber: receipt.buildNumber,
  archiveSha256: "c".repeat(64),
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

function run(
  stage:
    | "expo"
    | "await"
    | "ota"
    | "submit"
    | "recover-local"
    | "build-local"
    | "prepare-local"
    | "submit-local"
    | "verify-local",
  options: {
    delivered?: boolean;
    shared?: boolean;
    stale?: boolean;
    preview?: string;
    buildCommit?: string;
    handedOffBuildNumber?: string;
    nativeHandoff?: string;
    submissionHandoff?: string;
    localHandoff?: string;
    appleKnowsArchive?: boolean;
    submissionLog?: { archiveSha256?: string; revision?: string; submissionIds: string[] };
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "edo-preflight-release-test-"));
  const mobile = join(root, "mobile");
  const bin = join(root, "bin");
  const trace = join(root, "trace");
  const state = join(root, "submitted");
  const output = join(root, "output");
  const expoBundle = join(root, "ota");
  const localFile = join(root, "local-archive.json");
  const trustedFile = join(root, "trusted.json");
  const observedAt = Date.now();
  const fixture = {
    appStoreAppId: appStoreApp,
    group: preflightGroup,
    groupId: preflightGroupId,
    isInternalGroup: true,
    observedAt,
  };
  const unavailable = { ...fixture, memberBuildIds: [], knownBuilds: [], builds: [] };
  const uploaded = { ...receipt, uploadedDate: new Date(observedAt + 1000).toISOString() };
  const available = {
    ...fixture,
    memberBuildIds: [receipt.id],
    knownBuilds: [uploaded],
    builds: [uploaded],
  };
  const handoff = options.localHandoff ? JSON.parse(options.localHandoff) : null;
  try {
    mkdirSync(join(mobile, "scripts"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(trace, "");
    writeFileSync(output, "");
    writeFileSync(trustedFile, "[]");
    if (options.appleKnowsArchive) writeFileSync(state, "");
    if (stage === "prepare-local" || stage === "submit-local") {
      writeFileSync(join(root, "edo-preflight.ipa"), "synthetic archive");
    }
    if (stage === "submit-local") {
      writeFileSync(
        localFile,
        options.localHandoff ?? JSON.stringify({ ...localArchive, preparedAt: observedAt }),
      );
    }
    if (stage === "ota") {
      mkdirSync(expoBundle);
      writeFileSync(join(expoBundle, "metadata.json"), "{}");
    }
    copyFileSync(new URL("../eas.json", import.meta.url), join(mobile, "eas.json"));
    for (const name of [
      "publish-preflight.sh",
      "preflight-plan.mts",
      "preflight-delivery.mts",
      "check-preflight-env.cjs",
    ]) {
      copyFileSync(new URL(`../scripts/${name}`, import.meta.url), join(mobile, "scripts", name));
    }
    writeFileSync(
      join(mobile, "scripts", "load-preflight-native-handoffs.sh"),
      [
        'test "$GH_TOKEN" = "synthetic Actions value" || exit 1',
        'test "$PREFLIGHT_LOCAL_RUNTIME" = "$MOCK_RUNTIME" || exit 1',
        'if [ "$PREFLIGHT_LOCAL_SUBMITTED" = true ]; then printf "%s\\n" "$MOCK_LOCAL_SUBMISSIONS";',
        'else printf "%s\\n" "$MOCK_LOCAL_ARCHIVES"; fi',
      ].join("\n"),
    );
    writeFileSync(
      join(mobile, "scripts", "describe-preflight-ipa.sh"),
      [
        'test -z "$EXPO_TOKEN$ASC_API_KEY_P8$GH_TOKEN" || exit 1',
        'test -s "$1" && test "$2" = "$TARGET" && test "$3" = "$MOCK_RUNTIME" && test "$4" = "$GITHUB_RUN_ID" || exit 1',
        'printf "%s\\n" "$MOCK_LOCAL_ARCHIVE"',
      ].join("\n"),
    );
    writeFileSync(
      join(mobile, "scripts", "preflight-apple.mts"),
      [
        'import { existsSync } from "node:fs";',
        "console.log(existsSync(process.env.MOCK_STATE) ? process.env.MOCK_AVAILABLE : process.env.MOCK_UNAVAILABLE);",
      ].join("\n"),
    );
    writeFileSync(
      join(bin, "git"),
      [
        "#!/usr/bin/env node",
        'const { existsSync } = require("node:fs");',
        'if (process.argv[2] === "rev-parse") console.log(process.env.TARGET);',
        'if (process.argv[2] === "ls-remote") {',
        "  const moved = existsSync(process.env.MOCK_MOVED);",
        '  console.log((moved ? "d".repeat(40) : process.env.TARGET) + "\\trefs/heads/main");',
        "}",
      ].join("\n"),
      { mode: 0o700 },
    );
    writeFileSync(join(bin, "sleep"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o700 });
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/usr/bin/env node",
        'if (process.env.GH_TOKEN !== "synthetic Actions value") process.exit(2);',
        "const endpoint = process.argv.at(-1);",
        'if (endpoint.includes("/actions/runs/11/jobs?")) console.log(process.env.MOCK_RUN_JOBS);',
        'else if (endpoint.endsWith("/actions/jobs/20/logs")) process.stdout.write(process.env.MOCK_RUN_LOGS);',
        "else process.exit(3);",
      ].join("\n"),
      { mode: 0o700 },
    );
    writeFileSync(join(bin, "eas-cli-local-build-plugin"), "#!/usr/bin/env bash\nexit 0\n", {
      mode: 0o700,
    });
    writeFileSync(
      join(bin, "pnpm"),
      [
        "#!/usr/bin/env node",
        'const fs = require("node:fs");',
        "const args = process.argv.slice(2);",
        'if (args[0] === "bin" && args[1] === "-w") { console.log(process.env.MOCK_BIN); process.exit(0); }',
        'if (args.shift() !== "exec") process.exit(4);',
        "const cli = args.shift();",
        'if (cli === "expo-updates") {',
        "  if (process.env.ASC_API_KEY_P8 || process.env.EXPO_TOKEN) process.exit(11);",
        "  console.log(JSON.stringify({runtimeVersion: process.env.MOCK_RUNTIME})); process.exit(0);",
        "}",
        'if (cli === "expo") {',
        '  if (process.env.ASC_API_KEY_P8 || process.env.EXPO_TOKEN || args[0] !== "export") process.exit(12);',
        '  const dir = args[args.indexOf("--output-dir") + 1];',
        '  fs.mkdirSync(dir); fs.writeFileSync(dir + "/metadata.json", "{}"); process.exit(0);',
        "}",
        'if (cli !== "eas") process.exit(4);',
        "const command = args[0];",
        'fs.appendFileSync(process.env.MOCK_TRACE, JSON.stringify(args) + "\\n");',
        "if (process.env.GH_TOKEN || process.env.ASC_API_KEY_P8) process.exit(5);",
        "switch (command) {",
        '  case "env:pull":',
        '    if (!["expo", "ota", "build-local"].includes(process.env.MOCK_STAGE)) process.exit(6);',
        '    fs.writeFileSync(args[args.indexOf("--path") + 1], process.env.MOCK_PREVIEW);',
        "    break;",
        '  case "build:list": console.log(process.env.MOCK_DELIVERED === "yes" ? "[" + process.env.MOCK_BUILD + "]" : "[]"); break;',
        '  case "build:view": console.log(process.env.MOCK_BUILD); break;',
        '  case "build":',
        '    if (process.env.EAS_LOCAL_BUILD_PLUGIN_PATH !== process.env.MOCK_BIN + "/eas-cli-local-build-plugin") process.exit(15);',
        '    if (!args.includes("--local") || !args.includes("--freeze-credentials") || args.some(arg => arg.startsWith("--auto-submit"))) process.exit(7);',
        '    fs.writeFileSync(args[args.indexOf("--output") + 1], "synthetic archive"); break;',
        '  case "channel:list":',
        '    if (process.env.MOCK_STALE === "yes") fs.writeFileSync(process.env.MOCK_MOVED, "moved");',
        "    console.log(process.env.MOCK_CHANNELS); break;",
        '  case "submit:list":',
        '    if (process.env.MOCK_STAGE === "verify-local" || process.env.MOCK_LOCAL_SUBMISSIONS !== "[]") {',
        '      console.log("[" + process.env.MOCK_LOCAL_SUBMISSION + "]"); break;',
        "    }",
        '    console.log(process.env.MOCK_DELIVERED === "yes" || fs.existsSync(process.env.MOCK_STATE) ? "[" + process.env.MOCK_SUBMISSION + "]" : "[]"); break;',
        '  case "submit": {',
        "    const key = process.env.ASC_API_KEY_PATH;",
        '    if (!["submit", "submit-local"].includes(process.env.MOCK_STAGE) || !key || key.startsWith(process.cwd() + "/") ||',
        '      !fs.readFileSync(key,"utf8").includes("synthetic") || !args.includes("--no-auto-testflight-setup")) process.exit(8);',
        "    fs.writeFileSync(process.env.MOCK_STATE, key);",
        '    if (process.env.MOCK_STAGE === "submit-local") console.log("Submission details: https://expo.dev/accounts/webertim/projects/edo/submissions/" + JSON.parse(process.env.MOCK_LOCAL_SUBMISSION).id);',
        "    break;",
        "  }",
        '  case "update":',
        '    if (!args.includes("--skip-bundler") || args[args.indexOf("--branch") + 1] !== "preflight" ||',
        '      !fs.existsSync(process.env.PREFLIGHT_OTA_DIR + "/metadata.json")) process.exit(9);',
        "    break;",
        "  default: process.exit(10);",
        "}",
      ].join("\n"),
      { mode: 0o700 },
    );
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
        GITHUB_STEP_SUMMARY: join(root, "summary"),
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: root,
        TARGET: revision,
        FORCE_BUILD: "false",
        EXPO_TOKEN: "synthetic Expo value",
        GH_TOKEN: ["expo", "ota", "recover-local"].includes(stage) ? "synthetic Actions value" : "",
        ASC_API_KEY_P8: ["submit", "prepare-local", "submit-local", "verify-local"].includes(stage)
          ? "synthetic Apple value"
          : "",
        TESTFLIGHT_EVIDENCE: JSON.stringify(
          options.delivered || options.appleKnowsArchive ? available : unavailable,
        ),
        PREFLIGHT_NATIVE:
          options.nativeHandoff ?? JSON.stringify({ id: buildId, revision, runtime }),
        PREFLIGHT_LOCAL_RUNTIME: runtime,
        PREFLIGHT_LOCAL_EXISTING:
          options.localHandoff ??
          JSON.stringify({
            ...localArchive,
            preparedAt: observedAt,
            submissionId: localSubmissionId,
          }),
        PREFLIGHT_TRUSTED_FILE: trustedFile,
        PREFLIGHT_OTA_DIR: expoBundle,
        PREFLIGHT_OTA_RUNTIME: runtime,
        PREFLIGHT_BUILD:
          options.submissionHandoff ??
          JSON.stringify({
            id: buildId,
            revision,
            runtime,
            marketingVersion: signedBuild.appVersion,
            buildNumber: options.handedOffBuildNumber ?? signedBuild.appBuildVersion,
          }),
        MOCK_STAGE: stage,
        MOCK_RUNTIME: runtime,
        MOCK_LOCAL_ARCHIVE: JSON.stringify(localArchive),
        MOCK_BIN: bin,
        MOCK_LOCAL_ARCHIVES: handoff && !handoff.submissionId ? JSON.stringify([handoff]) : "[]",
        MOCK_LOCAL_SUBMISSIONS: handoff?.submissionId ? JSON.stringify([handoff]) : "[]",
        MOCK_LOCAL_SUBMISSION: JSON.stringify(localSubmission),
        MOCK_RUN_JOBS: JSON.stringify({
          total_count: options.submissionLog ? 1 : 0,
          jobs: options.submissionLog
            ? [
                {
                  id: 20,
                  name: "publish / local_native",
                  run_id: 11,
                  head_sha: options.submissionLog.revision ?? revision,
                  status: "completed",
                  steps: [
                    {
                      name: "Schedule the exact local archive for internal TestFlight",
                      started_at: "2026-11-29T17:00:00Z",
                      conclusion: "cancelled",
                    },
                  ],
                },
              ]
            : [],
        }),
        MOCK_RUN_LOGS: options.submissionLog
          ? [
              `2026-11-29T17:01:00.123Z Edo Preflight submitting archive SHA-256 ${options.submissionLog.archiveSha256 ?? localArchive.archiveSha256}`,
              ...options.submissionLog.submissionIds.map(
                (id) =>
                  `2026-11-29T17:02:00.123Z Submission details: https://expo.dev/accounts/webertim/projects/edo/submissions/${id}`,
              ),
              "",
            ].join("\n")
          : "",
        MOCK_BUILD: JSON.stringify({
          ...signedBuild,
          gitCommitHash: options.buildCommit ?? revision,
        }),
        MOCK_SUBMISSION: JSON.stringify(submission),
        MOCK_CHANNELS: JSON.stringify({
          currentPage: options.shared ? [channel, { ...channel, name: "public" }] : [channel],
        }),
        MOCK_TRACE: trace,
        MOCK_STATE: state,
        MOCK_MOVED: join(root, "main-moved"),
        MOCK_STALE: options.stale ? "yes" : "",
        MOCK_PREVIEW: options.preview ?? "# No overriding variables",
        MOCK_DELIVERED: options.delivered ? "yes" : "",
        MOCK_AVAILABLE: JSON.stringify(available),
        MOCK_UNAVAILABLE: JSON.stringify(unavailable),
      },
    });
    if (result.error) throw result.error;
    const commands = readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((entry) => JSON.parse(entry) as string[]);
    return {
      status: result.status,
      diagnostic: result.stderr,
      commands,
      output: readFileSync(output, "utf8"),
      recorded: readFileSync(output, "utf8").includes("ready=true")
        ? JSON.parse(readFileSync(localFile, "utf8"))
        : null,
      scheduled: readFileSync(output, "utf8").includes("submitted=true")
        ? JSON.parse(readFileSync(join(root, "local-submission.json"), "utf8"))
        : null,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("exports without publishing and then checks a new eligible snapshot and the revision again", () => {
  const exported = run("expo", { delivered: true });
  expect(exported.status, exported.diagnostic).toBe(0);
  expect(exported.output).toContain("action=ota");
  expect(exported.commands.some(([command]) => command === "update")).toBe(false);
  const shipped = run("ota", { delivered: true });
  expect(shipped.status, shipped.diagnostic).toBe(0);
  expect(shipped.commands.at(-1)).toContain("update");
  const superseded = run("ota", { delivered: true, stale: true });
  expect(superseded.status, superseded.diagnostic).toBe(0);
  expect(superseded.commands.some(([command]) => command === "update")).toBe(false);
  const withdrawn = run("ota");
  expect(withdrawn.status).not.toBe(0);
  expect(withdrawn.commands.some(([command]) => command === "update")).toBe(false);
});

test("refuses to publish to an Expo branch shared by another channel", () => {
  const result = run("ota", { delivered: true, shared: true });
  expect(result.status).not.toBe(0);
  expect(result.commands.some(([command]) => command === "update")).toBe(false);
});

test("rejects a preview secret whose value the Expo CLI could not verify", () => {
  const result = run("expo", { preview: "# RUNTIME_TOKEN=***** (secret)" });
  expect(result.status).not.toBe(0);
  expect(result.diagnostic).toContain("secret visibility");
  expect(result.commands.map(([command]) => command)).toEqual(["env:pull"]);
});

test("rejects unexpected Expo preview variables without loading their values", () => {
  const result = run("expo", {
    delivered: true,
    preview: "NODE_OPTIONS=--require=./must-not-load.js",
  });
  expect(result.status).not.toBe(0);
  expect(result.diagnostic).toContain("NODE_OPTIONS");
  expect(result.diagnostic).not.toContain("must-not-load.js");
  expect(result.commands.map(([command]) => command)).toEqual(["env:pull"]);
});

test("still submits a previously handed-off hosted native archive by exact EAS ID", () => {
  const ready = run("await");
  expect(ready.status, ready.diagnostic).toBe(0);
  expect(ready.output).toContain("action=submit");
  expect(ready.output).toContain(buildId);
  const submissionHandoff = ready.output
    .split("\n")
    .find((line) => line.startsWith("build="))
    ?.slice(6);
  if (!submissionHandoff) throw new Error("Missing signed build handoff");
  const submitted = run("submit", { submissionHandoff });
  expect(submitted.status, submitted.diagnostic).toBe(0);
  expect(submitted.commands.filter(([command]) => command === "submit")).toEqual([
    expect.arrayContaining(["--id", buildId, "--wait"]),
  ]);
  expect(submitted.commands.some(([command]) => command === "env:pull")).toBe(false);
});

test("selects the native macOS lane without queuing a hosted archive", () => {
  const selected = run("expo");
  expect(selected.status, selected.diagnostic).toBe(0);
  expect(selected.output).toContain(`action=build-local\nruntime=${runtime}`);
  expect(selected.commands.map(([command]) => command)).toEqual([
    "env:pull",
    "build:list",
    "submit:list",
  ]);
  const built = run("build-local");
  expect(built.status, built.diagnostic).toBe(0);
  expect(built.output).toContain("built=true");
  expect(built.commands.at(-1)).toEqual(
    expect.arrayContaining(["build", "--local", "--profile", "preflight"]),
  );
});

test("attests an unused Apple identity and submits only the exact signed archive path", () => {
  const prepared = run("prepare-local");
  expect(prepared.status, prepared.diagnostic).toBe(0);
  expect(prepared.recorded).toEqual({ ...localArchive, preparedAt: expect.any(Number) });
  const occupied = run("prepare-local", { appleKnowsArchive: true });
  expect(occupied.status).not.toBe(0);
  expect(occupied.output).not.toContain("ready=true");
  const submitted = run("submit-local");
  expect(submitted.status, submitted.diagnostic).toBe(0);
  expect(submitted.commands.filter(([command]) => command === "submit")).toEqual([
    expect.arrayContaining(["--path", expect.stringMatching(/\/edo-preflight\.ipa$/), "--no-wait"]),
  ]);
  expect(submitted.scheduled).toEqual({
    ...localArchive,
    preparedAt: expect.any(Number),
    submissionId: localSubmissionId,
  });
  const alreadyUploaded = run("submit-local", { appleKnowsArchive: true });
  expect(alreadyUploaded.status).not.toBe(0);
  expect(alreadyUploaded.commands.some(([command]) => command === "submit")).toBe(false);
});

test("refuses an altered archive and never reuploads a verified local handoff", () => {
  const altered = run("submit-local", {
    localHandoff: JSON.stringify({
      ...localArchive,
      archiveSha256: "f".repeat(64),
      preparedAt: Date.now(),
    }),
  });
  expect(altered.status).not.toBe(0);
  expect(altered.commands.some(([command]) => command === "submit")).toBe(false);
  const recovered = run("verify-local", { appleKnowsArchive: true });
  expect(recovered.status, recovered.diagnostic).toBe(0);
  expect(recovered.commands.some(([command]) => command === "submit")).toBe(false);
  const prepared = { ...localArchive, preparedAt: Date.now() };
  const interrupted = run("verify-local", {
    appleKnowsArchive: true,
    localHandoff: JSON.stringify(prepared),
  });
  expect(interrupted.status).not.toBe(0);
  expect(interrupted.diagnostic).toContain("no confirmed EAS receipt");
  expect(interrupted.commands.some(([command]) => command === "submit")).toBe(false);
  const rerun = run("recover-local", {
    localHandoff: JSON.stringify({ ...prepared, submissionId: localSubmissionId }),
  });
  expect(rerun.status, rerun.diagnostic).toBe(0);
  expect(rerun.output).toContain(`"submissionId":"${localSubmissionId}"`);
  expect(rerun.commands).toEqual([]);
});

test("publishes OTA for a finished local submission and rejects preparation-only evidence", () => {
  const prepared = { ...localArchive, preparedAt: Date.now() - 60_000 };
  const rejected = run("ota", { appleKnowsArchive: true, localHandoff: JSON.stringify(prepared) });
  expect(rejected.status).not.toBe(0);
  expect(rejected.commands.some(([command]) => command === "update")).toBe(false);
  const published = run("ota", {
    appleKnowsArchive: true,
    localHandoff: JSON.stringify({ ...prepared, submissionId: localSubmissionId }),
  });
  expect(published.status, published.diagnostic).toBe(0);
  expect(published.commands.at(-1)).toContain("update");
});

test("recovers the exact EAS ID when cancellation prevents artifact upload", () => {
  const localHandoff = JSON.stringify({ ...localArchive, preparedAt: Date.now() });
  const submissionIds = [localSubmissionId];
  const recovered = run("recover-local", { localHandoff, submissionLog: { submissionIds } });
  expect(recovered.status, recovered.diagnostic).toBe(0);
  expect(recovered.output).toContain(`"submissionId":"${localSubmissionId}"`);
  expect(recovered.commands).toEqual([]);

  for (const mismatch of [{ revision: "d".repeat(40) }, { archiveSha256: "e".repeat(64) }]) {
    const unconfirmed = run("recover-local", {
      localHandoff,
      submissionLog: { ...mismatch, submissionIds },
    });
    expect(unconfirmed.status, unconfirmed.diagnostic).toBe(0);
    expect(unconfirmed.output).not.toContain("submissionId");
  }

  const ambiguous = run("recover-local", {
    localHandoff,
    submissionLog: { submissionIds: [localSubmissionId, buildId] },
  });
  expect(ambiguous.status).not.toBe(0);
  expect(ambiguous.output).not.toContain("local_archive");
  expect(ambiguous.diagnostic).toContain("Conflicting submission IDs");
});

test("refuses a different source revision or build number in the Apple submission handoff", () => {
  for (const options of [{ buildCommit: "d".repeat(40) }, { handedOffBuildNumber: "99" }]) {
    const result = run("submit", options);
    expect(result.status).not.toBe(0);
    expect(result.commands.some(([command]) => command === "submit")).toBe(false);
  }
});
