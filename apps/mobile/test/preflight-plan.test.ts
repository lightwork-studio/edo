import { expect, test } from "vitest";
import {
  appStoreApp,
  planPreflight,
  preflightGroup,
  preflightGroupId,
} from "../scripts/preflight-plan.mts";

const runtime = "a".repeat(40);
const newest = { runtime, version: "0.1.0", build: "20" };
const receipt = {
  id: "AppleBuildResource-ABC",
  marketingVersion: "0.1.0",
  buildNumber: "20",
  platform: "IOS",
  processingState: "VALID",
  internalBuildState: "IN_BETA_TESTING",
  expired: false,
  expirationDate: "2099-02-28T17:30:00.123-08:00",
};
const testFlight = {
  appStoreAppId: appStoreApp,
  group: preflightGroup,
  groupId: preflightGroupId,
  isInternalGroup: true,
  observedAt: Date.now(),
  memberBuildIds: [receipt.id],
  knownBuilds: [receipt],
  builds: [receipt],
};
const input = { runtime, newest, forceBuild: false, testFlight };

test("updates the newest build once the internal testers have it", () => {
  expect(planPreflight(input)).toEqual({ action: "ota", version: "0.1.0", build: "20" });
});

test("builds when the newest build can't take the update, or when asked to", () => {
  expect(planPreflight({ ...input, newest: null })).toEqual({ action: "build" });
  // Testers have the newest build, so an older one with this runtime doesn't help them.
  expect(planPreflight({ ...input, newest: { ...newest, runtime: "b".repeat(40) } })).toEqual({
    action: "build",
  });
  expect(planPreflight({ ...input, forceBuild: true })).toEqual({ action: "build" });
  const expired = { ...receipt, expired: true };
  expect(
    planPreflight({ ...input, testFlight: { ...testFlight, knownBuilds: [expired], builds: [] } }),
  ).toEqual({ action: "build" });
  // Its record is missing, so nobody knows which updates it takes.
  const newer = { ...receipt, id: "newer", buildNumber: "100" };
  expect(
    planPreflight({ ...input, testFlight: { ...testFlight, builds: [receipt, newer] } }),
  ).toEqual({
    action: "build",
  });
});

test("ships no update while the testers don't have the recorded build", () => {
  const waiting = { action: "wait", version: "0.1.0", build: "20" };
  for (const wrong of [
    { processingState: "PROCESSING" },
    { internalBuildState: "MISSING_EXPORT_COMPLIANCE" },
    { internalBuildState: "READY_FOR_BETA_TESTING" },
    { expirationDate: "2020-01-01T00:00:00Z" },
    { expirationDate: "invalid-date" },
    { expirationDate: "2099" },
    { expirationDate: "2099-02-30T00:00:00Z" },
    { platform: "MAC_OS" },
    { marketingVersion: "0.2.0" },
    { buildNumber: "2" },
  ]) {
    const other = { ...receipt, ...wrong };
    expect(
      planPreflight({
        ...input,
        testFlight: { ...testFlight, knownBuilds: [other], builds: [other] },
      }),
      JSON.stringify(wrong),
    ).toEqual(waiting);
  }
  // Uploaded, but Apple doesn't list it yet.
  expect(
    planPreflight({
      ...input,
      testFlight: { ...testFlight, memberBuildIds: [], knownBuilds: [], builds: [] },
    }),
  ).toEqual(waiting);
  expect(
    planPreflight({ ...input, testFlight: { ...testFlight, memberBuildIds: ["other"] } }),
  ).toEqual(waiting);
});

test("stops at a build Apple rejected instead of uploading the same again", () => {
  for (const processingState of ["FAILED", "INVALID"]) {
    const rejected = { ...testFlight, knownBuilds: [{ ...receipt, processingState }], builds: [] };
    expect(() => planPreflight({ ...input, testFlight: rejected })).toThrow(
      "Apple rejected build 20",
    );
    expect(planPreflight({ ...input, forceBuild: true, testFlight: rejected })).toEqual({
      action: "build",
    });
  }
});

test("fails closed for malformed records and for stale or foreign TestFlight evidence", () => {
  const stale = { ...testFlight, observedAt: Date.now() - 10 * 60_000 };
  expect(() => planPreflight({ ...input, testFlight: stale })).toThrow("evidence is too old");
  for (const wrong of [
    { runtime: "" },
    { newest: { ...newest, version: "malformed" } },
    { newest: { ...newest, build: "  " } },
    { newest: { runtime } as typeof newest },
    { testFlight: { ...testFlight, appStoreAppId: "123456789" } },
    { testFlight: { ...testFlight, group: "Public beta" } },
    { testFlight: { ...testFlight, groupId: "dfecd1e1-9a43-41a8-b75b-3c0bdd36d68a" } },
    { testFlight: { ...testFlight, isInternalGroup: false } },
  ]) {
    expect(() => planPreflight({ ...input, ...wrong }), JSON.stringify(wrong)).toThrow(
      "Invalid Edo Preflight planning evidence.",
    );
  }
});
