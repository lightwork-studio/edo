import { readdirSync, readFileSync } from "node:fs";
import { URL } from "node:url";
import { expect, test } from "vitest";

const read = (name: string) =>
  readFileSync(
    new URL(`../../../.github/workflows/${name}.yml`, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");

/** The workflow's jobs by name: the text under `jobs:`, split at two-space keys. */
const jobs = (workflow: string): Record<string, string> =>
  Object.fromEntries(
    workflow
      .slice(workflow.indexOf("\njobs:\n"))
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1)
      .map((job) => [job.trim().split(":")[0], job]),
  );
const permissions = (job = "") => job.match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1];

const workflow = read("preflight-publish");
const all = jobs(workflow);
const caller = jobs(read("preflight")).publish ?? "";

test("builds the app in a job that holds nothing to steal", () => {
  const build = all.build ?? "";
  // The native build runs whatever CocoaPods fetched. An environment, a secret, a write permission
  // or a token left by checkout would hand it something to steal.
  expect(build).toContain('scripts/build-app.sh "$RUNNER_TEMP/app.tar"');
  expect(build).not.toMatch(/environment:|secrets\b|github\.token|GITHUB_TOKEN/i);
  expect(permissions(build)).toBe("      contents: read\n");
  expect(build).toContain("persist-credentials: false");
  // Every other job stays away from the native build, and only publish gets the app.
  for (const [name, job] of Object.entries(all)) {
    if (name === "build") continue;
    expect(job, name).not.toMatch(/build-app|pod install|xcodebuild|prebuild/);
    expect(job.includes("name: edo-preflight-unsigned"), name).toBe(name === "publish");
  }
});

test("neither writes nor restores a cache that other workflows share", () => {
  expect(caller).toMatch(/^ {4}cache-mode: none$/m);
  expect(workflow).not.toMatch(/^\s*(- )?(cache|package-manager-cache):|actions\/cache/m);
});

test("unpacks artifacts only with a release that keeps their files in the folder given", () => {
  // Older ones let a zip with "a/../../b" write anywhere, such as over the scripts that the job
  // with the credentials runs next (GHSA-6jrj-vc65-c983).
  const folder = new URL("../../../.github/workflows/", import.meta.url);
  const used = readdirSync(folder).flatMap(
    (name) => readFileSync(new URL(name, folder), "utf8").match(/download-artifact@\w+/g) ?? [],
  );
  expect(new Set(used)).toEqual(
    new Set(["download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333"]),
  );
});

test("does nothing with a credential while publishing is paused", () => {
  for (const name of ["decide", "ota", "publish"]) {
    const steps = (all[name] ?? "").split(/\n(?= {6}- )/).slice(1);
    expect(steps.length, name).toBeGreaterThan(4);
    for (const step of steps) {
      // The upload has only what an earlier step made.
      const condition = step.includes("upload-artifact")
        ? "if: steps.release.outputs.action == 'ota'"
        : "if: vars.EDO_PREFLIGHT_ENABLED == 'true'";
      expect(step, name).toContain(condition);
    }
  }
});

test("lets only the record job write, and it runs no code from the repository", () => {
  for (const [name, job] of Object.entries(all)) {
    // Each job names its permissions, so none falls back to what the caller has.
    expect(permissions(job), name).toBeDefined();
    if (name !== "record") expect(permissions(job), name).not.toContain("write");
  }
  const record = all.record ?? "";
  expect(permissions(record)).toBe("      deployments: write\n");
  expect(record).not.toMatch(/environment:|secrets\.|uses:|scripts\//i);
  expect(record.slice(record.indexOf("run: |"))).not.toContain("${{");
});

test("records a build where the release script looks for it, with all it needs", () => {
  expect(all.record).toContain("-f environment=edo-preflight -f task=ios-build");
  for (const field of ["runtime", "version", "build"]) {
    expect(all.record).toContain(`"payload[${field}]=$`);
  }
  // Also after a publish that failed once the build was up: it mustn't be uploaded again.
  expect(all.record).toContain("if: ${{ !cancelled() && needs.publish.outputs.built != '' }}");
  const script = readFileSync(new URL("../scripts/publish-preflight.sh", import.meta.url), "utf8");
  expect(script).toContain("deployments?environment=edo-preflight&task=ios-build&per_page=1");
});

test("passes on every secret it names, and holds the queue from the decision to the delivery", () => {
  // A secret the caller doesn't pass is empty in there, even one of the environment: the caller
  // passes it by name, and a job with that environment then gets the environment's value.
  const names = [...new Set(workflow.match(/(?<=secrets\.)\w+/g))].sort();
  expect(names).toHaveLength(5);
  // Sentry's token lives only in the sentry environment, and an empty one skips the upload quietly.
  expect(caller).toMatch(/^ {6}SENTRY_AUTH_TOKEN: \$\{\{ secrets\.SENTRY_AUTH_TOKEN \}\}$/m);
  expect(workflow.slice(0, workflow.indexOf("\njobs:\n"))).toMatch(
    /^ {6}SENTRY_AUTH_TOKEN:\n {8}required: false$/m,
  );
  const passed = [...caller.matchAll(/^ {6}(\w+): \$\{\{ secrets\.\1 \}\}$/gm)];
  expect(passed.map(([, name]) => name).sort()).toEqual(names);
  expect(caller).toMatch(/^ {6}group: edo-preflight-ios\n {6}queue: max$/m);
  expect(workflow).not.toContain("concurrency:");
  // publish may skip the check for a newer commit only in the attempt that decided.
  expect(all.decide).toContain("attempt: ${{ github.run_attempt }}");
  expect(all.publish).toContain(
    "PREFLIGHT_DECIDED: ${{ needs.decide.outputs.attempt == github.run_attempt }}",
  );
});

test("gives Sentry's token only to the sentry job, which holds nothing else", () => {
  expect(all.build).toContain('scripts/build-app.sh "$RUNNER_TEMP/app.tar" "$RUNNER_TEMP/sentry"');
  const steps = Object.entries(all).flatMap(([job, text]) =>
    text.split(/\n(?= {6}- )/).map((step) => ({ job, step })),
  );
  const holders = steps
    .filter(({ step }) => step.includes("secrets.SENTRY_AUTH_TOKEN"))
    .map(({ job, step }) => `${job}: ${step.match(/run: (.+)/)?.[1]}`);
  expect(holders).toEqual([
    'sentry: bash scripts/upload-sentry.sh "$KIND" "$RUNNER_TEMP/sentry" "$BUILD_ROOT"',
  ]);
  const sentry = all.sentry ?? "";
  expect(sentry).toMatch(/^ {4}environment: sentry$/m);
  // Variables come from the job's environment, and EDO_PREFLIGHT_ENABLED lives only in
  // edo-preflight: a vars term in here would always be empty and skip the job.
  expect(sentry).not.toMatch(/vars\./);
  expect(sentry.match(/secrets\.\w+/g)).toEqual(["secrets.SENTRY_AUTH_TOKEN"]);
  expect(permissions(sentry)).toBe("      contents: read\n");
  expect(sentry).toContain("persist-credentials: false");
  // It runs once the update or the build is out, and only it gets the build's Sentry files.
  expect(sentry).toMatch(/^ {4}needs: \[decide, ota, build, publish\]$/m);
  for (const [name, job] of Object.entries(all)) {
    if (name === "build") continue;
    expect(job.includes("name: edo-preflight-sentry"), name).toBe(name === "sentry");
  }
});

test("uploads to the Sentry project that the app's plugin names", () => {
  const app = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
  const [, plugin] = app.expo.plugins.find(
    (entry: unknown) => Array.isArray(entry) && entry[0] === "@sentry/react-native/expo",
  );
  const script = readFileSync(new URL("../scripts/upload-sentry.sh", import.meta.url), "utf8");
  expect(script).toContain(
    `SENTRY_ORG=${plugin.organization} SENTRY_PROJECT=${plugin.project} SENTRY_URL=${plugin.url}`,
  );
});

test("ships a release whatever happens to its Sentry files", () => {
  const sentry = all.sentry ?? "";
  expect(sentry).toMatch(/^ {4}continue-on-error: true$/m);
  expect(sentry).toMatch(/!cancelled\(\)/);
  const upload = (all.build ?? "")
    .split(/\n(?= {6}- )/)
    .find((step) => step.includes("name: edo-preflight-sentry"));
  expect(upload).toContain("if-no-files-found: warn");
  const download = sentry
    .split(/\n(?= {6}- )/)
    .find((step) => step.includes("name: edo-preflight-sentry"));
  expect(download).toContain("continue-on-error: true");
  const build = readFileSync(new URL("../scripts/build-app.sh", import.meta.url), "utf8");
  // React Native deletes the packager's map, which holds the debug ID, unless our script composes.
  expect(build).toContain('COMPOSE_SOURCEMAP_PATH="$PWD/scripts/compose-source-maps.cjs"');
  expect(build).toContain('cp -R "$work/app.xcarchive/dSYMs/." "$sentry_out/dSYMs/"');
  expect(build).toContain("::warning::");
});

test("keeps the release credentials away from everything Sentry gets", () => {
  for (const name of ["ota", "publish"]) {
    expect(all[name], name).not.toMatch(/SENTRY|edo-preflight-sentry/);
  }
  const script = readFileSync(new URL("../scripts/publish-preflight.sh", import.meta.url), "utf8");
  expect(script).not.toMatch(/sentry/i);
});
