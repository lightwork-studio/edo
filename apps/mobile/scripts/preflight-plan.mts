import { readFileSync } from "node:fs";

export const appStoreApp = "6840244969";
export const preflightGroup = "Archive Restore";
export const preflightGroupId = "cea7ca9a-9d7a-4089-9d81-46be7dbe9ac9";
const maxReceiptAgeMs = 5 * 60_000;

export type TestFlightBuild = {
  readonly id: string;
  readonly marketingVersion: string;
  readonly buildNumber: string;
  readonly platform: string;
  readonly processingState: string;
  readonly internalBuildState: string;
  readonly expired: boolean;
  readonly expirationDate: string;
};

/** What preflight-apple.mts reads from App Store Connect. */
export type TestFlightEvidence = {
  readonly appStoreAppId: string;
  readonly group: string;
  readonly groupId: string;
  readonly isInternalGroup: boolean;
  readonly observedAt: number;
  readonly memberBuildIds: readonly string[];
  readonly knownBuilds: readonly Omit<TestFlightBuild, "internalBuildState">[];
  readonly builds: readonly TestFlightBuild[];
};

/** A build the workflow's record job recorded after its upload. */
export type RecordedBuild = {
  readonly runtime: string;
  readonly version: string;
  readonly build: string;
};

type PlanInput = {
  readonly runtime: string;
  /** Null when no build has been recorded yet. */
  readonly newest: RecordedBuild | null;
  readonly forceBuild: boolean;
  readonly testFlight: TestFlightEvidence;
};

const isRuntime = (value: unknown) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

function isRecord(newest: RecordedBuild) {
  return (
    isRuntime(newest.runtime) &&
    typeof newest.version === "string" &&
    /^\d+\.\d+\.\d+$/.test(newest.version) &&
    typeof newest.build === "string" &&
    /^\d+(?:\.\d+){0,2}$/.test(newest.build)
  );
}

function unexpired(value: unknown, now: number) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    )
  ) {
    return false;
  }
  const day = value.slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00Z`);
  return (
    Number.isFinite(midnight) &&
    new Date(midnight).toISOString().startsWith(day) &&
    Date.parse(value) > now
  );
}

/**
 * Decides how a revision with this runtime reaches the testers. Only the newest recorded build
 * counts, because it is the one they have:
 * - `ota`: it takes an update with this runtime, and the internal group has it.
 * - `wait`: it would take the update, but the group doesn't have it (yet).
 * - `build`: they need a new one, or have a newer one that isn't recorded.
 */
export function planPreflight({ runtime, newest, forceBuild, testFlight }: PlanInput) {
  const now = Date.now();
  if (
    !isRuntime(runtime) ||
    typeof forceBuild !== "boolean" ||
    (newest !== null && !isRecord(newest)) ||
    testFlight?.appStoreAppId !== appStoreApp ||
    testFlight.group !== preflightGroup ||
    testFlight.groupId !== preflightGroupId ||
    testFlight.isInternalGroup !== true ||
    !Number.isFinite(testFlight.observedAt) ||
    testFlight.observedAt > now + 30_000 ||
    !Array.isArray(testFlight.memberBuildIds) ||
    !Array.isArray(testFlight.knownBuilds) ||
    !Array.isArray(testFlight.builds)
  ) {
    throw new Error("Invalid Edo Preflight planning evidence.");
  }
  if (now - testFlight.observedAt > maxReceiptAgeMs) {
    throw new Error(
      "The TestFlight evidence is too old. Re-run all jobs, not only the failed ones.",
    );
  }
  if (forceBuild || newest?.runtime !== runtime) return { action: "build" };

  const { version, build } = newest;
  // A build whose record is missing, or an old one recorded late: the update wouldn't reach testers.
  if (testFlight.builds.some(({ buildNumber }) => Number(buildNumber) > Number(build))) {
    return { action: "build" };
  }
  const isNewest = (receipt: Omit<TestFlightBuild, "internalBuildState">) =>
    receipt?.platform === "IOS" &&
    receipt.marketingVersion === version &&
    receipt.buildNumber === build;
  const known = testFlight.knownBuilds.find(isNewest);
  if (known?.processingState === "FAILED" || known?.processingState === "INVALID") {
    throw new Error(
      `Apple rejected build ${build}. Resolve that issue before dispatching force_build.`,
    );
  }
  if (known?.expired) return { action: "build" };

  const members = new Set(testFlight.memberBuildIds);
  const available = testFlight.builds.some(
    (receipt) =>
      isNewest(receipt) &&
      typeof receipt.id === "string" &&
      receipt.id.length > 0 &&
      members.has(receipt.id) &&
      receipt.processingState === "VALID" &&
      receipt.internalBuildState === "IN_BETA_TESTING" &&
      receipt.expired === false &&
      unexpired(receipt.expirationDate, now),
  );
  return { action: available ? "ota" : "wait", version, build };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(planPreflight(JSON.parse(readFileSync(0, "utf8")) as PlanInput)));
  } catch (error) {
    if (error instanceof Error && /^(Apple rejected|The TestFlight evidence)/.test(error.message)) {
      console.error(error.message);
    } else {
      console.error("Could not plan an Edo iOS Preflight release from the supplied evidence.");
    }
    process.exitCode = 1;
  }
}
