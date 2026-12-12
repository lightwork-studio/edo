import { type Description, type ObjectDescription, object } from "./description.ts";
import { type SyncRelease, syncCandidate } from "./negotiation.ts";
import { recordContent, recordRules0_1 } from "./records.ts";
import { favoriteRecordId, maxSyncPage, maxSyncSubmissions } from "./sync-messages.ts";
import { syncErrorCodes } from "./wire-values.ts";

/*
 * What `pnpm contract:freeze` writes for a release. A test compares each frozen copy with this
 * output, so a change to the shared definitions that alters a frozen release fails.
 */

const releaseRules: Readonly<Record<string, readonly string[]>> = { "0.1": recordRules0_1 };
const maxRevision: Description = {
  type: "number",
  integer: true,
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const accountRevision: Description = { ...maxRevision, minimum: 0 };
const wireId: Description = { type: "id", maxLength: 1024 };
const recordId: Description = { type: "id", maxLength: 1024 * 1024 };
const releases: Description = {
  type: "array",
  of: { type: "release" },
  minItems: 1,
  maxItems: 64,
  unique: true,
};
const features: Description = { type: "array", of: { type: "token" }, maxItems: 64, unique: true };
const literal = (value: string): Description => ({ type: "literal", value });
const union = (discriminator: string, variants: ObjectDescription[]): Description => ({
  type: "union",
  discriminator,
  variants,
});

function changeDescription(): Description {
  const key = { kind: { type: "token" }, id: recordId, revision: maxRevision } as const;
  return union("state", [
    object({ state: literal("live"), ...key, content: { type: "json-object" } }),
    object({ state: literal("deleted"), ...key }),
    object({ state: literal("unavailable"), ...key }),
  ]);
}

function messageDescriptions(release: string) {
  const scope = { accountBinding: wireId, release: literal(release), lineage: wireId } as const;
  const mutation = {
    submissionId: wireId,
    kind: { type: "token" },
    id: recordId,
    baseRevision: { type: "nullable", of: maxRevision },
  } as const;
  const change = changeDescription();
  const receipt = { submissionId: wireId } as const;
  return {
    pushRequest: object({
      ...scope,
      submissions: {
        type: "array",
        minItems: 1,
        maxItems: maxSyncSubmissions,
        of: union("op", [
          object({ op: literal("put"), ...mutation, content: { type: "json-object" } }),
          object({ op: literal("delete"), ...mutation }),
        ]),
      },
    }),
    pushResponse: object({
      ...scope,
      results: {
        type: "array",
        maxItems: maxSyncSubmissions,
        of: union("status", [
          object({ status: literal("accepted"), ...receipt, revision: maxRevision }),
          object({
            status: literal("conflict"),
            ...receipt,
            reason: { type: "enum", values: ["stale", "deleted", "exists"] },
            current: { type: "nullable", of: change },
          }),
          object({
            status: literal("rejected"),
            ...receipt,
            code: { type: "enum", values: ["invalid-content", "submission-reused"] },
            message: { type: "text", maxLength: 1000 },
          }),
          object({
            status: literal("retryable"),
            ...receipt,
            reason: { type: "enum", values: ["temporarily-unavailable"] },
          }),
        ]),
      },
    }),
    pullRequest: object(
      {
        ...scope,
        cursor: accountRevision,
        limit: { type: "number", integer: true, minimum: 1, maximum: maxSyncPage },
      },
      ["limit"],
    ),
    pullResponse: object({
      ...scope,
      cursor: accountRevision,
      hasMore: { type: "boolean" },
      changes: { type: "array", maxItems: maxSyncPage, of: change },
    }),
  } satisfies Record<string, Description>;
}

const negotiation = {
  helloRequest: object({ releases, features }),
  helloResponse: object({
    release: { type: "release" },
    features,
    accountBinding: wireId,
    lineage: wireId,
    revision: accountRevision,
    restoredFrom: { type: "nullable", of: object({ lineage: wireId, revision: accountRevision }) },
  }),
  refusal: object({ status: literal("update-required"), supportedReleases: releases }),
  errorResponse: object({
    error: object({
      code: { type: "enum", values: [...syncErrorCodes] },
      message: { type: "text", maxLength: 1000 },
    }),
  }),
} satisfies Record<string, Description>;

const negotiationRules = [
  "Every request carries an authenticated credential outside the body. The server derives the account from it.",
  "POST /sync/hello: the server picks the first release in its own preference order that the client offers and returns the features both sides list. With no common release it answers 426 with the refusal and ends any negotiated session for that credential.",
  "POST /sync/history reads the same hello response with no features and leaves negotiated sessions intact.",
  "POST /sync/push and /sync/pull carry the negotiated release, account binding and lineage. Without a negotiated session they answer 426 with an update-required error.",
  "A restored history's restoredFrom lineage differs from the current lineage, and its revision does not exceed the current revision.",
  "Push results keep submission order and submission IDs. An accepted revision is at least the submission's base revision.",
  "A conflict copy has the submission's kind and ID and a revision at least its base. A deleted reason comes with a deleted copy, and an exists reason with a copy that is not deleted. A put that meets a deleted copy has the deleted reason.",
  "A pull page lists each record once, in ascending revision after the request cursor, and its cursor equals the last listed revision. A page with more to follow advances the cursor. A final page reaches at least the revision negotiated in hello.",
  "A request body is at most 768 KiB and a response body at most 1 MiB of JSON. Record content has at most 50,000 values and a depth of 40.",
  "A request that is not a POST answers 405 with no body. Other failures answer with the error response and a 4xx or 5xx status.",
  "A later release may add record kinds and optional fields. It does not widen an existing field's values, because an older peer checks them.",
];

/** Releases this build defines. Each one needs a frozen copy and an archived peer. */
export const knownReleases: readonly SyncRelease[] = [syncCandidate];

/** The material frozen for one release. */
export function describeFrozenRelease(release: SyncRelease) {
  const rules = releaseRules[release.release];
  if (!rules) throw new Error(`Release ${release.release} has no record rules`);
  const kinds = Object.fromEntries(
    release.writableKinds.map((kind) => {
      const content = recordContent(release.release, kind);
      if (!content) throw new Error(`Release ${release.release} has no ${kind} description`);
      return [kind, content];
    }),
  );
  return {
    release: release.release,
    features: [...release.features],
    kinds,
    rules,
    messages: messageDescriptions(release.release),
    negotiation,
    negotiationRules,
  };
}

const T = Date.parse("2026-11-27T07:30:00Z");
const LINEAGE = "synthetic-history-1";
const ACCOUNT = "synthetic-account-1";
const bls = (sourceId: string, name: string, kcal: number) => ({
  id: { provider: "bls", sourceId },
  name,
  release: "bls-4.0",
  preparation: "raw",
  nutrition: {
    basis: "per-100-g",
    nutrients: {
      kcal,
      proteinG: 1.2,
      availableCarbohydratesG: 14,
      fatG: 0.3,
      fiberG: 2.4,
    },
  },
});
const item = (id: string, grams: number) => ({
  id,
  food: bls("F110100", "Apfel, roh", 54),
  portion: { amount: grams, unit: "g" },
  nutrients: {
    kcal: (54 * grams) / 100,
    proteinG: (1.2 * grams) / 100,
    availableCarbohydratesG: (14 * grams) / 100,
    fatG: (0.3 * grams) / 100,
    fiberG: (2.4 * grams) / 100,
  },
});
const favoriteId = favoriteRecordId("bls", "F110100");

/** One realistic synthetic record of every 0.1 kind, keyed by kind with its record ID. */
export const sampleRecords: Readonly<Record<string, { id: string; content: object }>> = {
  meal: {
    id: "meal-1",
    content: {
      id: "meal-1",
      localDay: "2026-11-27",
      occurredAt: T,
      utcOffsetMinutes: 60,
      items: [item("meal-1-item-1", 150)],
    },
  },
  "custom-food": {
    id: "food-1",
    content: {
      id: { provider: "local", sourceId: "food-1" },
      name: "Overnight oats",
      release: null,
      preparation: "prepared",
      nutrition: {
        basis: "per-portion",
        nutrients: {
          kcal: 320,
          proteinG: 14,
          availableCarbohydratesG: 44,
          fatG: 9,
          fiberG: null,
        },
        portionSize: { amount: 250, unit: "g" },
      },
    },
  },
  recipe: {
    id: "recipe-1",
    content: {
      id: "recipe-1",
      name: "Apple compote",
      ingredients: [item("recipe-1-item-1", 500)],
      servings: 4,
      cookedWeightG: 420,
    },
  },
  "meal-template": {
    id: "template-1",
    content: { id: "template-1", name: "Snack", items: [item("template-1-item-1", 120)] },
  },
  favorite: { id: favoriteId, content: { provider: "bls", sourceId: "F110100" } },
  "weigh-in": {
    id: "weight-1",
    content: { id: "weight-1", localDay: "2026-11-27", occurredAt: T, kg: 74.25 },
  },
  "nutrition-target": {
    id: "target-1",
    content: {
      id: "target-1",
      effectiveDay: "2026-11-27",
      configuredAt: T,
      mode: "manual",
      target: { kcal: 2200, proteinG: 150, fatG: 70, availableCarbohydratesG: 242.5 },
    },
  },
};

/** Example messages for a release. Tests check them against the current decoders. */
export function exampleMessages(release: SyncRelease = syncCandidate) {
  const scope = { accountBinding: ACCOUNT, release: release.release, lineage: LINEAGE };
  const kinds = release.writableKinds.filter((kind) => sampleRecords[kind]);
  const sample = (kind: string) => {
    const record = sampleRecords[kind];
    if (!record) throw new Error(`No sample ${kind}`);
    return record;
  };
  const weight = sample("weigh-in");
  const pushRequest = {
    ...scope,
    submissions: [
      ...kinds.map((kind, index) => ({
        op: "put",
        submissionId: `submission-${index + 1}`,
        kind,
        id: sample(kind).id,
        baseRevision: null,
        content: sample(kind).content,
      })),
      {
        op: "put",
        submissionId: "submission-edit",
        kind: "weigh-in",
        id: weight.id,
        baseRevision: kinds.indexOf("weigh-in") + 1,
        content: { ...weight.content, kg: 74.5 },
      },
      {
        op: "delete",
        submissionId: "submission-delete",
        kind: "meal-template",
        id: sample("meal-template").id,
        baseRevision: kinds.indexOf("meal-template") + 1,
      },
    ],
  };
  const pushResponse = {
    ...scope,
    results: [
      ...kinds.map((_kind, index) => ({
        status: "accepted",
        submissionId: `submission-${index + 1}`,
        revision: index + 1,
      })),
      { status: "accepted", submissionId: "submission-edit", revision: kinds.length + 1 },
      { status: "accepted", submissionId: "submission-delete", revision: kinds.length + 2 },
    ],
  };
  const rejectedRequest = {
    ...scope,
    submissions: [
      {
        op: "put",
        submissionId: "submission-stale",
        kind: "weigh-in",
        id: weight.id,
        baseRevision: 3,
        content: { ...weight.content, kg: 75 },
      },
      {
        op: "put",
        submissionId: "submission-after-delete",
        kind: "meal",
        id: "meal-2",
        baseRevision: 4,
        content: { ...sample("meal").content, id: "meal-2" },
      },
      {
        op: "put",
        submissionId: "submission-invalid",
        kind: "weigh-in",
        id: "weight-2",
        baseRevision: null,
        content: { ...weight.content, id: "weight-2", kg: -1 },
      },
      {
        op: "put",
        submissionId: "submission-busy",
        kind: "weigh-in",
        id: "weight-3",
        baseRevision: null,
        content: { ...weight.content, id: "weight-3" },
      },
    ],
  };
  const rejectedResponse = {
    ...scope,
    results: [
      {
        status: "conflict",
        submissionId: "submission-stale",
        reason: "stale",
        current: {
          state: "live",
          kind: "weigh-in",
          id: weight.id,
          revision: 9,
          content: { ...weight.content, kg: 74.75 },
        },
      },
      {
        status: "conflict",
        submissionId: "submission-after-delete",
        reason: "deleted",
        current: { state: "deleted", kind: "meal", id: "meal-2", revision: 10 },
      },
      {
        status: "rejected",
        submissionId: "submission-invalid",
        code: "invalid-content",
        message: "Invalid weigh-in.kg",
      },
      {
        status: "retryable",
        submissionId: "submission-busy",
        reason: "temporarily-unavailable",
      },
    ],
  };
  const pullRequest = { ...scope, cursor: 0, limit: maxSyncPage };
  const pullResponse = {
    ...scope,
    changes: [
      ...kinds.map((kind, index) => ({
        state: "live",
        kind,
        id: sample(kind).id,
        revision: index + 1,
        content: sample(kind).content,
      })),
      { state: "deleted", kind: "meal", id: "meal-2", revision: 10 },
      // A later writer added a field. An older peer keeps it and repeats it unchanged.
      {
        state: "live",
        kind: "weigh-in",
        id: "weight-4",
        revision: 11,
        content: {
          id: "weight-4",
          localDay: "2026-11-26",
          occurredAt: T - 86_400_000,
          kg: 74.4,
          device: { source: "scale", model: "synthetic" },
        },
      },
      { state: "unavailable", kind: "recipe", id: "recipe-2", revision: 12 },
      // An older peer keeps a record kind from a later release as an opaque copy.
      {
        state: "live",
        kind: "later-kind",
        id: "later-1",
        revision: 13,
        content: { note: "kept by older peers" },
      },
    ],
    cursor: 13,
    hasMore: false,
  };
  const examples = {
    helloRequest: { releases: [release.release], features: [...release.features] },
    helloResponse: {
      release: release.release,
      features: [...release.features],
      accountBinding: ACCOUNT,
      lineage: LINEAGE,
      revision: 12,
      restoredFrom: { lineage: "synthetic-history-0", revision: 8 },
    },
    refusal: { status: "update-required", supportedReleases: [release.release] },
    pushRequest,
    pushResponse,
    rejectedRequest,
    rejectedResponse,
    pullRequest,
    pullResponse,
    errors: [
      { error: { code: "update-required", message: "Connect again before syncing records" } },
      {
        error: {
          code: "cursor-reset",
          message: "The sync cursor is ahead of this account history",
        },
      },
      { error: { code: "account-changed", message: "The message belongs to a different account" } },
    ],
  };
  return examples;
}
