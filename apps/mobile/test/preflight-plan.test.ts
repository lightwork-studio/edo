import { expect, test } from "vitest";
import { appStoreApp, preflightGroup, preflightGroupId } from "../scripts/preflight-delivery.mts";
import { planPreflight } from "../scripts/preflight-plan.mts";

const runtime = "a".repeat(40);
const app = { id: "fd9dba15-d0b8-4594-a2b0-aed4cc0a0b7a" };
const buildId = "e129cdf8-e236-4cad-96a4-305822754a20";
const revision = "b".repeat(40);
const build = {
  id: buildId,
  app,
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
  message: "Edo Preflight aaaaaaaaaaaa (999)",
};
const submission = {
  app,
  platform: "IOS",
  status: "FINISHED",
  iosConfig: { ascAppIdentifier: appStoreApp },
  submittedBuild: { id: buildId },
};
const receipt = {
  id: "05243217-2785-4a99-a62f-7803966e6114",
  marketingVersion: "0.1.0",
  buildNumber: "3",
  platform: "IOS",
  processingState: "VALID",
  internalBuildState: "IN_BETA_TESTING",
  expired: false,
  expirationDate: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
};
const testFlight = {
  appStoreAppId: appStoreApp,
  group: preflightGroup,
  groupId: preflightGroupId,
  isInternalGroup: true,
  observedAt: Date.now(),
  memberBuildIds: [],
  builds: [],
  knownBuilds: [],
};
const input = {
  revision,
  nativeBuildIds: [buildId],
  runtime,
  message: build.message,
  forceBuild: false,
  builds: [build],
  submissions: [],
  testFlight,
};

test("builds only when no matching signed or in-flight archive exists", () => {
  expect(planPreflight({ ...input, builds: [] })).toEqual({ action: "build" });
  expect(planPreflight({ ...input, builds: [{ ...build, status: "ERRORED" }] })).toEqual({
    action: "build",
  });
  expect(planPreflight({ ...input, builds: [{ ...build, status: "IN_QUEUE" }] })).toEqual({
    action: "wait-for-build",
    buildId,
  });
  expect(planPreflight(input)).toMatchObject({ action: "submit", buildId });
});

test("reuses an undelivered archive only for the approved source and build profile", () => {
  const stale = { ...build, gitCommitHash: "c".repeat(40) };
  for (const candidate of [
    stale,
    { ...stale, status: "IN_PROGRESS" },
    { ...build, buildProfile: "other" },
  ]) {
    expect(planPreflight({ ...input, builds: [candidate] })).toEqual({ action: "build" });
  }
  expect(
    planPreflight({
      ...input,
      builds: [stale],
      submissions: [submission],
      testFlight: {
        ...testFlight,
        memberBuildIds: [receipt.id],
        builds: [receipt],
        knownBuilds: [receipt],
      },
    }),
  ).toMatchObject({ action: "ota", buildId });
});

test("requires a trusted workflow handoff to reuse a signed but undelivered archive", () => {
  expect(() => planPreflight({ ...input, nativeBuildIds: [] })).toThrow(
    "An EAS build exists without a verified native handoff",
  );
});

test("uses the exact archive after a failed submit and waits for ongoing or accepted uploads", () => {
  expect(
    planPreflight({ ...input, submissions: [{ ...submission, status: "ERRORED" }] }),
  ).toMatchObject({ action: "submit", buildId });
  for (const status of ["AWAITING_BUILD", "IN_QUEUE", "IN_PROGRESS", "FINISHED"]) {
    expect(planPreflight({ ...input, submissions: [{ ...submission, status }] })).toMatchObject({
      action: "verify-delivery",
      buildId,
    });
  }
  expect(
    planPreflight({
      ...input,
      testFlight: { ...testFlight, knownBuilds: [{ ...receipt, processingState: "PROCESSING" }] },
    }),
  ).toMatchObject({ action: "verify-delivery", buildId });
});

test("diagnoses terminal Apple processing and records without a confirmed submission", () => {
  const failed = { ...receipt, processingState: "INVALID" };
  expect(() =>
    planPreflight({ ...input, testFlight: { ...testFlight, knownBuilds: [failed] } }),
  ).toThrow("Apple rejected this archive");
  expect(() =>
    planPreflight({
      ...input,
      submissions: [{ ...submission, status: "ERRORED" }],
      testFlight: {
        ...testFlight,
        memberBuildIds: [receipt.id],
        builds: [receipt],
        knownBuilds: [receipt],
      },
    }),
  ).toThrow("Apple has the build but EAS delivery is unconfirmed");
});

test("replaces an expired EAS archive that was never delivered", () => {
  expect(
    planPreflight({ ...input, builds: [{ ...build, expirationDate: "2020-01-01T00:00:00Z" }] }),
  ).toEqual({ action: "build" });
});

test("publishes OTA only after delivery and reserves a manual rebuild for its own run", () => {
  const delivered = {
    ...input,
    submissions: [submission],
    testFlight: {
      ...testFlight,
      memberBuildIds: [receipt.id],
      builds: [receipt],
      knownBuilds: [receipt],
    },
  };
  expect(planPreflight(delivered)).toMatchObject({ action: "ota", buildId });
  expect(planPreflight({ ...delivered, forceBuild: true, message: "another run" })).toEqual({
    action: "build",
  });
  expect(planPreflight({ ...delivered, forceBuild: true })).toMatchObject({
    action: "verify-delivery",
    buildId,
  });
  expect(
    planPreflight({
      ...input,
      submissions: [submission],
      testFlight: { ...testFlight, knownBuilds: [{ ...receipt, expired: true }] },
    }),
  ).toEqual({ action: "build" });
});

test("recovers the recorded local build without starting another upload", () => {
  const preparedAt = Date.now() - 60_000;
  const archive = {
    revision: "c".repeat(40),
    runtime,
    runId: "51",
    marketingVersion: "0.1.0",
    buildNumber: "3",
    archiveSha256: "e".repeat(64),
    preparedAt,
  };
  const local = { ...input, builds: [], localArchives: [archive], runId: "52" };
  const submissionId = "e80da343-ecaa-4ce8-8a5e-55eee55aa1be";
  const scheduled = { ...archive, submissionId };
  const exactSubmission = { ...submission, id: submissionId, submittedBuild: null };
  const uploaded = { ...receipt, uploadedDate: new Date(preparedAt + 1000).toISOString() };
  expect(planPreflight(local)).toEqual({ action: "verify-local", archive });
  expect(planPreflight({ ...local, forceBuild: true })).toEqual({
    action: "verify-local",
    archive,
  });
  expect(planPreflight({ ...local, forceBuild: true, reconciledRunId: "99" })).toEqual({
    action: "verify-local",
    archive,
  });
  expect(planPreflight({ ...local, forceBuild: true, reconciledRunId: archive.runId })).toEqual({
    action: "build",
  });
  expect(
    planPreflight({ ...local, forceBuild: true, runId: archive.runId, revision: archive.revision }),
  ).toEqual({ action: "verify-local", archive });
  const appStoreMatch = {
    ...local,
    testFlight: {
      ...testFlight,
      memberBuildIds: [uploaded.id],
      builds: [uploaded],
      knownBuilds: [uploaded],
    },
  };
  expect(planPreflight(appStoreMatch)).toEqual({ action: "verify-local", archive });
  const delivered = {
    ...appStoreMatch,
    localArchives: [scheduled],
    submissions: [exactSubmission],
  };
  expect(planPreflight(delivered)).toMatchObject({ action: "ota", buildId: uploaded.id });
  expect(planPreflight({ ...delivered, forceBuild: true })).toEqual({ action: "build" });
  expect(
    planPreflight({
      ...delivered,
      forceBuild: true,
      reconciledRunId: archive.runId,
      submissions: [{ ...exactSubmission, status: "IN_PROGRESS" }],
    }),
  ).toEqual({ action: "verify-local", archive: scheduled });
  expect(
    planPreflight({
      ...local,
      forceBuild: true,
      reconciledRunId: archive.runId,
      testFlight: { ...testFlight, knownBuilds: [{ ...uploaded, processingState: "PROCESSING" }] },
    }),
  ).toEqual({ action: "verify-local", archive });
  for (const unrelated of [
    { ...exactSubmission, id: buildId },
    { ...exactSubmission, submittedBuild: { id: buildId } },
    { ...exactSubmission, status: "IN_PROGRESS" },
  ]) {
    expect(planPreflight({ ...delivered, submissions: [unrelated] })).toEqual({
      action: "verify-local",
      archive: scheduled,
    });
  }
  expect(() =>
    planPreflight({ ...delivered, submissions: [{ ...exactSubmission, status: "ERRORED" }] }),
  ).toThrow("EAS did not deliver the exact local submission");
  expect(
    planPreflight({ ...delivered, testFlight: { ...delivered.testFlight, memberBuildIds: [] } }),
  ).toEqual({ action: "verify-local", archive: scheduled });
  expect(
    planPreflight({
      ...local,
      localArchives: [{ ...archive, buildNumber: "2" }, scheduled],
      submissions: [{ ...exactSubmission, status: "IN_PROGRESS" }],
    }),
  ).toEqual({ action: "verify-local", archive: scheduled });
  expect(planPreflight({ ...delivered, runtime: "d".repeat(40) })).toEqual({ action: "build" });
  const earlierUpload = { ...uploaded, uploadedDate: new Date(preparedAt - 2000).toISOString() };
  expect(() =>
    planPreflight({
      ...delivered,
      testFlight: {
        ...delivered.testFlight,
        builds: [earlierUpload],
        knownBuilds: [earlierUpload],
      },
    }),
  ).toThrow("Apple build identity does not match");
  expect(() =>
    planPreflight({ ...local, localArchives: [archive, { ...archive, runId: "52" }] }),
  ).toThrow("Conflicting local Preflight archives");
});
