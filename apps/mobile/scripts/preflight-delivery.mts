import { readFileSync } from "node:fs";

const expoProject = "fd9dba15-d0b8-4594-a2b0-aed4cc0a0b7a";
const iosBundle = "studio.lightwork.edo";
const preflightChannel = "preflight";
export const appStoreApp = "6840244969";
export const preflightGroup = "Archive Restore";
export const preflightGroupId = "cea7ca9a-9d7a-4089-9d81-46be7dbe9ac9";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const maxReceiptAgeMs = 5 * 60_000;

export type ExpoBuild = {
  readonly id: string;
  readonly app?: { readonly id?: string };
  readonly appIdentifier?: string;
  readonly appVersion?: string;
  readonly appBuildVersion?: string;
  readonly gitCommitHash?: string;
  readonly buildProfile?: string;
  readonly expirationDate?: string;
  readonly platform: string;
  readonly distribution?: string;
  readonly isForIosSimulator?: boolean;
  readonly status: string;
  readonly message?: string;
  readonly runtime?: { readonly version?: string } | null;
  readonly updateChannel?: { readonly name?: string } | null;
};

type ExpoSubmission = {
  readonly id?: string;
  readonly status: string;
  readonly platform: string;
  readonly app?: { readonly id?: string };
  readonly iosConfig?: { readonly ascAppIdentifier?: string };
  readonly submittedBuild?: { readonly id?: string } | null;
};

export type TestFlightBuild = {
  readonly id: string;
  readonly marketingVersion: string;
  readonly buildNumber: string;
  readonly platform: string;
  readonly processingState: string;
  readonly internalBuildState: string;
  readonly expired: boolean;
  readonly expirationDate: string;
  readonly uploadedDate?: string;
};

export type LocalPreflightArchive = {
  readonly revision: string;
  readonly runtime: string;
  readonly marketingVersion: string;
  readonly buildNumber: string;
  readonly archiveSha256: string;
  readonly runId: string;
  readonly preparedAt: number;
  readonly submissionId?: string;
};

export type DeliveryEvidence = {
  readonly runtime: string;
  readonly builds: readonly ExpoBuild[];
  readonly submissions: readonly ExpoSubmission[];
  readonly localArchives?: readonly LocalPreflightArchive[];
  readonly testFlight: {
    readonly appStoreAppId: string;
    readonly group: string;
    readonly groupId: string;
    readonly isInternalGroup: boolean;
    readonly observedAt: number;
    readonly memberBuildIds: readonly string[];
    readonly builds: readonly TestFlightBuild[];
  };
};

const commitHash = /^[0-9a-f]{40}$/;
const marketingVersionPattern = /^\d+\.\d+\.\d+$/;
const buildNumberPattern = /^\d+(?:\.\d+){0,2}$/;

export function validLocalPreflightArchive(archive: unknown): archive is LocalPreflightArchive {
  if (!archive || typeof archive !== "object") return false;
  const {
    revision,
    runtime,
    marketingVersion,
    buildNumber,
    archiveSha256,
    runId,
    preparedAt,
    submissionId,
  } = archive as Partial<LocalPreflightArchive>;
  return (
    typeof revision === "string" &&
    commitHash.test(revision) &&
    typeof runtime === "string" &&
    commitHash.test(runtime) &&
    typeof marketingVersion === "string" &&
    marketingVersionPattern.test(marketingVersion) &&
    typeof buildNumber === "string" &&
    buildNumberPattern.test(buildNumber) &&
    typeof archiveSha256 === "string" &&
    /^[0-9a-f]{64}$/.test(archiveSha256) &&
    typeof runId === "string" &&
    /^[1-9]\d*$/.test(runId) &&
    typeof preparedAt === "number" &&
    Number.isSafeInteger(preparedAt) &&
    preparedAt > 0 &&
    (submissionId === undefined || (typeof submissionId === "string" && uuid.test(submissionId)))
  );
}

export function matchesLocalArchiveUpload(
  archive: LocalPreflightArchive,
  receipt: Pick<TestFlightBuild, "uploadedDate">,
  now = Date.now(),
) {
  const uploadedAt = appleTimestamp(receipt.uploadedDate);
  return (
    archive.preparedAt <= now + 30_000 &&
    uploadedAt >= Math.floor(archive.preparedAt / 1000) * 1000 &&
    uploadedAt <= now + 30_000
  );
}

export function matchesPreflightStoreBuild(build: ExpoBuild, runtime: string) {
  return (
    build?.platform === "IOS" &&
    build.distribution === "STORE" &&
    build.isForIosSimulator !== true &&
    build.app?.id === expoProject &&
    build.appIdentifier === iosBundle &&
    build.runtime?.version === runtime &&
    build.updateChannel?.name === preflightChannel &&
    typeof build.id === "string" &&
    uuid.test(build.id)
  );
}

export function targetsPreflightSubmission(submission: ExpoSubmission, buildId: string) {
  return (
    submission?.platform === "IOS" &&
    submission.app?.id === expoProject &&
    submission.iosConfig?.ascAppIdentifier === appStoreApp &&
    submission.submittedBuild?.id === buildId
  );
}

export function targetsLocalPreflightSubmission(
  submission: ExpoSubmission,
  archive: LocalPreflightArchive,
) {
  return (
    archive.submissionId !== undefined &&
    submission?.id === archive.submissionId &&
    submission.platform === "IOS" &&
    submission.app?.id === expoProject &&
    submission.iosConfig?.ascAppIdentifier === appStoreApp &&
    submission.submittedBuild === null
  );
}

export function describePreflightBuild(build: ExpoBuild) {
  const { appVersion: marketingVersion, appBuildVersion: buildNumber } = build;
  if (
    typeof marketingVersion !== "string" ||
    !marketingVersionPattern.test(marketingVersion) ||
    typeof buildNumber !== "string" ||
    !buildNumberPattern.test(buildNumber)
  ) {
    return null;
  }
  return { buildId: build.id, marketingVersion, buildNumber };
}

function appleTimestamp(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    )
  ) {
    return NaN;
  }
  const day = value.slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day)
    ? Date.parse(value)
    : NaN;
}

/** Match fresh provider responses fetched by the authenticated release jobs. */
export function findDeliveredPreflightBuild(evidence: DeliveryEvidence) {
  const { runtime, builds, submissions, testFlight, localArchives = [] } = evidence;
  const now = Date.now();
  if (
    typeof runtime !== "string" ||
    !commitHash.test(runtime) ||
    testFlight?.appStoreAppId !== appStoreApp ||
    testFlight.group !== preflightGroup ||
    testFlight.groupId !== preflightGroupId ||
    testFlight.isInternalGroup !== true ||
    !Number.isFinite(testFlight.observedAt) ||
    testFlight.observedAt > now + 30_000 ||
    now - testFlight.observedAt > maxReceiptAgeMs ||
    !Array.isArray(builds) ||
    !Array.isArray(submissions) ||
    !Array.isArray(testFlight.memberBuildIds) ||
    !Array.isArray(testFlight.builds) ||
    !Array.isArray(localArchives) ||
    !localArchives.every(validLocalPreflightArchive)
  ) {
    throw new Error("Invalid Edo Preflight delivery evidence.");
  }

  const members = new Set(testFlight.memberBuildIds);
  function availableBuild(
    identity: Pick<TestFlightBuild, "marketingVersion" | "buildNumber">,
    archive?: LocalPreflightArchive,
  ) {
    return testFlight.builds.find(
      (receipt) =>
        receipt?.platform === "IOS" &&
        typeof receipt.id === "string" &&
        receipt.id.length > 0 &&
        members.has(receipt.id) &&
        receipt.processingState === "VALID" &&
        receipt.internalBuildState === "IN_BETA_TESTING" &&
        receipt.expired === false &&
        appleTimestamp(receipt.expirationDate) > now &&
        receipt.marketingVersion === identity.marketingVersion &&
        receipt.buildNumber === identity.buildNumber &&
        (archive === undefined || matchesLocalArchiveUpload(archive, receipt, now)),
    );
  }

  const localIdentities = new Set(
    localArchives.map((archive) => `${archive.marketingVersion}:${archive.buildNumber}`),
  );
  if (localIdentities.size !== localArchives.length) {
    throw new Error("Conflicting local Preflight archives.");
  }
  for (const archive of localArchives) {
    if (
      archive.runtime !== runtime ||
      !submissions.some(
        (submission) =>
          targetsLocalPreflightSubmission(submission, archive) && submission.status === "FINISHED",
      )
    )
      continue;
    const available = availableBuild(archive, archive);
    if (available) {
      return {
        buildId: available.id,
        marketingVersion: archive.marketingVersion,
        buildNumber: archive.buildNumber,
      };
    }
  }

  for (const build of builds) {
    if (
      build?.status !== "FINISHED" ||
      !matchesPreflightStoreBuild(build, runtime) ||
      build.isForIosSimulator !== false
    ) {
      continue;
    }

    const identity = describePreflightBuild(build);
    if (!identity) continue;
    const submitted = submissions.some(
      (submission) =>
        submission?.status === "FINISHED" &&
        targetsPreflightSubmission(submission, identity.buildId),
    );
    if (submitted && availableBuild(identity)) {
      return identity;
    }
  }
  return null;
}

if (import.meta.main) {
  try {
    const evidence = JSON.parse(readFileSync(0, "utf8")) as DeliveryEvidence;
    console.log(JSON.stringify(findDeliveredPreflightBuild(evidence)));
  } catch {
    console.error("Invalid Edo Preflight delivery evidence.");
    process.exitCode = 1;
  }
}
