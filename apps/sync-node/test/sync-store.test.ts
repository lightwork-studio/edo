import {
  chmodSync,
  copyFileSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AuthenticatedHistory,
  decodePullResponse,
  decodeSubmissionResult,
  favoriteRecordId,
  type JsonObject,
  maxSyncEnvelopeBytes,
  type NegotiatedSync,
  negotiateHello,
  type Submission,
  type SyncWireError,
  syncScope,
} from "@edo/contract";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { applyRecordContent } from "../src/record-projection.ts";
import {
  InvalidSyncContent,
  openSyncStore as openValidatedSyncStore,
  type SyncStore,
  type SyncStoreOptions,
} from "../src/sync-store.ts";
import { verifySyncSnapshot } from "../src/verify-snapshot.ts";

let directory: string;
let filename: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "edo-sync-store-"));
  filename = join(directory, "account-sync.sqlite");
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

// These fixtures isolate SQLite and packet behavior from the application record projection.
function openSyncStore(
  path: string,
  options: SyncStoreOptions = { applyContent: ({ submitted }) => submitted },
): SyncStore {
  return openValidatedSyncStore(path, options);
}

function sessionFor(history: AuthenticatedHistory | null): NegotiatedSync {
  if (!history) throw new Error("Missing synthetic account history");
  const hello = negotiateHello({ releases: ["0.1"], features: ["write-records"] }, history);
  if (hello.status !== "ready") throw new Error("Could not negotiate synthetic session");
  return hello.session;
}

function put(
  id: string,
  submissionId: string,
  baseRevision: number | null,
  content: JsonObject,
): Submission {
  return { kind: "meal", op: "put", id, submissionId, baseRevision, content };
}

function remove(id: string, submissionId: string, baseRevision: number | null): Submission {
  return { kind: "meal", op: "delete", id, submissionId, baseRevision };
}

function mealContent(...itemIds: string[]): JsonObject {
  return { items: itemIds.map((id) => ({ id })) };
}

function candidateV1(db: DatabaseSync) {
  // Everything added in v2 belongs to the owner index and its upkeep.
  db.exec(`
    DROP TRIGGER sync_claim_inserted_meal_items;
    DROP TRIGGER sync_replace_updated_meal_items;
    DROP TRIGGER sync_release_deleted_meal_items;
    DROP TABLE sync_meal_item_owners;
    PRAGMA user_version = 1;
  `);
}

function push(store: SyncStore, session: NegotiatedSync, ...submissions: Submission[]) {
  return store.push(session.accountBinding, session, {
    ...syncScope(session),
    submissions,
  });
}

function pull(store: SyncStore, session: NegotiatedSync, cursor = 0, limit?: number) {
  const request = {
    ...syncScope(session),
    cursor,
    ...(limit !== undefined && { limit }),
  };
  const response = store.pull(session.accountBinding, session, request);
  return decodePullResponse(response, request, session);
}

function expectWireError(action: () => unknown, code: SyncWireError["code"]) {
  expect(action).toThrow(expect.objectContaining({ code }));
}

function writeSnapshotFixture(path: string) {
  using store = openSyncStore(path);
  const alpha = sessionFor(store.createAccount("alpha", "history-alpha"));
  const beta = sessionFor(store.createAccount("beta", "history-beta"));
  store.createAccount("empty", "history-empty");
  expect(
    push(
      store,
      alpha,
      put("lunch", "first", null, mealContent("shared")),
      put("dinner", "second", null, mealContent("retired")),
    ).results,
  ).toMatchObject([{ status: "accepted" }, { status: "accepted" }]);
  expect(push(store, alpha, remove("dinner", "delete", 2)).results).toMatchObject([
    { status: "accepted", revision: 3 },
  ]);
  expect(
    push(store, beta, put("lunch", "first", null, mealContent("shared"))).results,
  ).toMatchObject([{ status: "accepted" }]);
}

test("verifies a real standalone snapshot with scoped item IDs, gaps and a newest tombstone", async () => {
  const path = join(directory, "snapshot with # and %25.sqlite");
  writeSnapshotFixture(path);
  const before = readFileSync(path);
  await expect(verifySyncSnapshot(path)).resolves.toBeUndefined();
  expect(readFileSync(path)).toEqual(before);
  expect(readdirSync(directory)).toEqual(["snapshot with # and %25.sqlite"]);

  {
    using legacy = new DatabaseSync(path);
    candidateV1(legacy);
  }
  {
    using upgraded = openSyncStore(path);
    expect(upgraded.history("alpha")?.revision).toBe(3);
  }
  {
    using optimized = new DatabaseSync(path);
    optimized.exec("ANALYZE");
  }
  await expect(verifySyncSnapshot(path)).resolves.toBeUndefined();
});

test.each([
  ["UTF-8", "a".repeat(65)],
  ["UTF-16le", "A".repeat(64)],
  ["UTF-16be", `${"a".repeat(63)}０`],
])("rejects a malformed request digest in a %s snapshot", async (encoding, digest) => {
  writeFileSync(filename, "", { mode: 0o600, flag: "wx" });
  {
    using db = new DatabaseSync(filename);
    db.exec(`PRAGMA encoding = '${encoding}'; CREATE TABLE marker (value); DROP TABLE marker;`);
  }
  writeSnapshotFixture(filename);
  await expect(verifySyncSnapshot(filename)).resolves.toBeUndefined();
  {
    using db = new DatabaseSync(filename);
    expect(
      db
        .prepare(
          "UPDATE sync_receipts SET digest = ? WHERE account_binding = 'alpha' AND submission_id = 'first'",
        )
        .run(digest).changes,
    ).toBe(1);
    expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
  }
  {
    using store = openSyncStore(filename);
    const alpha = sessionFor(store.history("alpha"));
    expect(push(store, alpha, put("lunch", "first", null, mealContent("shared"))).results).toEqual([
      expect.objectContaining({ status: "rejected", code: "submission-reused" }),
    ]);
  }
  const before = readFileSync(filename);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    /^A stored sync receipt has an invalid request digest$/,
  );
  expect(readFileSync(filename)).toEqual(before);
});

test.each([
  ["retryable", { status: "retryable", submissionId: "first", reason: "temporarily-unavailable" }],
  [
    "reused ID",
    { status: "rejected", submissionId: "first", code: "submission-reused", message: "Fixture" },
  ],
  [
    "compacted conflict",
    {
      status: "conflict",
      submissionId: "first",
      reason: "stale",
      current: { kind: "meal", id: "lunch", state: "unavailable", revision: 1 },
    },
  ],
  ["mismatched ID", { status: "accepted", submissionId: "other", revision: 1 }],
])("rejects a wire-valid %s as a standalone snapshot receipt", async (_name, outcome) => {
  writeSnapshotFixture(filename);
  expect(decodeSubmissionResult(outcome)).toEqual(outcome);
  {
    using db = new DatabaseSync(filename);
    const update = db.prepare(
      "UPDATE sync_receipts SET result = ? WHERE account_binding = 'alpha' AND submission_id = 'first'",
    );
    expect(update.run(JSON.stringify(outcome)).changes).toBe(1);
    expect(db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check).toBe("ok");
    expect(db.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
  }

  const before = readFileSync(filename);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    /^A stored sync receipt has an invalid terminal outcome$/,
  );
  expect(readFileSync(filename)).toEqual(before);
  expect(readdirSync(directory)).toEqual(["account-sync.sqlite"]);
});

test("rejects invalid UTF-8 in a stored receipt without reading a substituted character", async () => {
  writeSnapshotFixture(filename);
  const raw = Buffer.concat([
    Buffer.from('{"status":"rejected","submissionId":"first","code":"invalid-content","message":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
  {
    using db = new DatabaseSync(filename);
    expect(
      db
        .prepare(
          "UPDATE sync_receipts SET result = CAST(? AS TEXT) WHERE account_binding = 'alpha' AND submission_id = 'first'",
        )
        .run(raw).changes,
    ).toBe(1);
    expect(db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check).toBe("ok");
  }
  const before = readFileSync(filename);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    /^A stored sync receipt has an invalid terminal outcome$/,
  );
  expect(readFileSync(filename)).toEqual(before);
});

test("rejects a stale reason substituted for a stored deleted conflict", async () => {
  writeSnapshotFixture(filename);
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.history("alpha"));
    expect(
      push(store, session, put("dinner", "deleted-conflict", 2, mealContent("new-item"))).results,
    ).toMatchObject([
      { status: "conflict", reason: "deleted", current: { state: "deleted", revision: 3 } },
    ]);
    expect(
      push(store, session, put("absent", "missing-base", 2, mealContent("new-item"))).results,
    ).toMatchObject([{ status: "conflict", reason: "stale", current: null }]);
  }
  await expect(verifySyncSnapshot(filename)).resolves.toBeUndefined();
  {
    using db = new DatabaseSync(filename);
    expect(
      db
        .prepare(`
        UPDATE sync_receipts SET result = json_set(result, '$.reason', 'stale')
        WHERE account_binding = 'alpha' AND submission_id = 'deleted-conflict'`)
        .run().changes,
    ).toBe(1);
    expect(db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check).toBe("ok");
  }
  const before = readFileSync(filename);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    /^A stored sync receipt has an invalid terminal outcome$/,
  );
  expect(readFileSync(filename)).toEqual(before);
});

test("rejects an oversized persisted receipt even when its JSON decodes", async () => {
  writeSnapshotFixture(filename);
  const outcome = { status: "accepted", submissionId: "first", revision: 1 };
  const largeJson = JSON.stringify(outcome) + " ".repeat(maxSyncEnvelopeBytes);
  expect(decodeSubmissionResult(JSON.parse(largeJson))).toEqual(outcome);
  {
    using db = new DatabaseSync(filename);
    db.prepare(
      "UPDATE sync_receipts SET result = ? WHERE account_binding = 'alpha' AND submission_id = 'first'",
    ).run(largeJson);
  }
  const before = readFileSync(filename);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    /^A stored sync receipt has an invalid terminal outcome$/,
  );
  expect(readFileSync(filename)).toEqual(before);
});

test("charges a UTF-16 receipt by decoded UTF-8 bytes as well as stored bytes", async () => {
  writeFileSync(filename, "", { mode: 0o600, flag: "wx" });
  {
    using db = new DatabaseSync(filename);
    db.exec("PRAGMA encoding = 'UTF-16be'; CREATE TABLE marker (value); DROP TABLE marker;");
  }
  writeSnapshotFixture(filename);
  const outcome = {
    status: "conflict",
    submissionId: "first",
    reason: "exists",
    current: {
      kind: "meal",
      id: "lunch",
      revision: 1,
      state: "live",
      content: { note: "漢".repeat(360_000) },
    },
  };
  const json = JSON.stringify(outcome);
  expect(Buffer.byteLength(json)).toBeGreaterThan(maxSyncEnvelopeBytes);
  expect(Buffer.byteLength(json, "utf16le")).toBeLessThan(2 * maxSyncEnvelopeBytes);
  {
    using db = new DatabaseSync(filename);
    db.prepare(
      "UPDATE sync_receipts SET result = ? WHERE account_binding = 'alpha' AND submission_id = 'first'",
    ).run(json);
  }
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    /^A stored sync receipt has an invalid terminal outcome$/,
  );
}, 20_000);

test.each(["UTF-16le", "UTF-16be"])(
  "keeps a full historical conflict receipt in a %s snapshot after deletion",
  async (encoding) => {
    writeFileSync(filename, "", { mode: 0o600, flag: "wx" });
    {
      using db = new DatabaseSync(filename);
      db.exec(`PRAGMA encoding = '${encoding}'; CREATE TABLE marker (value); DROP TABLE marker;`);
    }
    const conflictId = "\u0001".repeat(1024);
    {
      using store = openSyncStore(filename);
      const session = sessionFor(store.createAccount("alpha", "history-alpha"));
      const content = { ...mealContent("captured-item"), note: "x".repeat(1_033_900) };
      expect(push(store, session, put("meal", "first", null, content)).results).toMatchObject([
        { status: "accepted", revision: 1 },
      ]);
      expect(push(store, session, put("meal", conflictId, null, {})).results).toMatchObject([
        { status: "conflict", reason: "exists", current: { revision: 1 } },
      ]);
      expect(push(store, session, remove("meal", "delete", 1)).results).toMatchObject([
        { status: "accepted", revision: 2 },
      ]);
    }
    {
      using db = new DatabaseSync(filename);
      const receipt = db
        .prepare(
          "SELECT result, octet_length(result) AS bytes FROM sync_receipts WHERE submission_id = ?",
        )
        .get(conflictId);
      if (typeof receipt?.bytes !== "number" || typeof receipt.result !== "string") {
        throw new Error("Expected the historical conflict");
      }
      expect(receipt.bytes).toBeGreaterThan(maxSyncEnvelopeBytes);
      expect(Buffer.byteLength(receipt.result)).toBeLessThanOrEqual(maxSyncEnvelopeBytes);
      db.exec(`
        UPDATE sync_accounts SET restored_lineage = lineage, restored_revision = revision,
          lineage = 'restored-history' WHERE account_binding = 'alpha'`);
    }
    const before = readFileSync(filename);
    await expect(verifySyncSnapshot(filename)).resolves.toBeUndefined();
    expect(readFileSync(filename)).toEqual(before);
  },
  20_000,
);

test.each([
  [
    "omitted ownership",
    "DELETE FROM sync_meal_item_owners WHERE account_binding = 'alpha'",
    "A meal item ownership claim is missing or wrong",
  ],
  [
    "unreachable history",
    "DELETE FROM sync_records WHERE account_binding = 'alpha' AND revision = 3",
    "An account revision is unreachable by pull",
  ],
  [
    "orphaned claim",
    "INSERT INTO sync_meal_item_owners VALUES ('alpha', 'ghost', 'lunch')",
    "A meal item ownership claim has no matching record",
  ],
  [
    "unexpected trigger",
    `CREATE TRIGGER extra BEFORE INSERT ON sync_accounts BEGIN
     SELECT RAISE(ABORT, 'Unexpected trigger'); END`,
    "Unexpected sync snapshot schema",
  ],
  [
    "unrelated schema",
    "CREATE TABLE unrelated (id INTEGER); CREATE VIEW duplicate AS SELECT id FROM unrelated;",
    "Unexpected sync snapshot schema",
  ],
  [
    "a modified statistics table",
    `ANALYZE; PRAGMA writable_schema = ON;
      UPDATE sqlite_schema SET sql = 'CREATE TABLE sqlite_stat1(tbl,idx,stat,unexpected)'
      WHERE name = 'sqlite_stat1';
      PRAGMA writable_schema = OFF`,
    "Unexpected sync snapshot schema",
  ],
  [
    "a trigger using a reserved statistics name",
    `CREATE TRIGGER extra AFTER INSERT ON sync_accounts BEGIN SELECT 1; END;
      PRAGMA writable_schema = ON;
      UPDATE sqlite_schema SET name = 'sqlite_stat4',
        sql = 'CREATE TRIGGER sqlite_stat4 AFTER INSERT ON sync_accounts BEGIN SELECT 1; END'
      WHERE name = 'extra';
      PRAGMA writable_schema = OFF`,
    "Unexpected sync snapshot schema",
  ],
  [
    "unencodable current record",
    // The content fits the stored byte limit but exceeds the available pull-page space.
    `UPDATE sync_records SET content = json_object('items', json_array(), 'large', hex(zeroblob(520000)))
      WHERE account_binding = 'alpha' AND revision = 3`,
    "A stored record exceeds the pull page limit",
  ],
  [
    "invalid account text",
    "UPDATE sync_accounts SET account_binding = CAST(X'FF' AS TEXT) WHERE account_binding = 'empty'",
    "A stored sync value has invalid text",
  ],
  [
    "invalid record text",
    `UPDATE sync_records SET record_id = CAST(X'FF' AS TEXT)
      WHERE account_binding = 'alpha' AND revision = 3`,
    "A stored sync value has invalid text",
  ],
])("rejects %s even when SQLite integrity passes", async (_name, edit, diagnostic) => {
  writeSnapshotFixture(filename);
  {
    using copy = new DatabaseSync(filename);
    if (edit.includes("writable_schema")) copy.enableDefensive?.(false);
    copy.exec(edit);
    expect(copy.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(copy.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
  }
  const before = readFileSync(filename);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(diagnostic);
  expect(readFileSync(filename)).toEqual(before);
});

test("matches meal ownership against SQLite's exact text identity", async () => {
  writeSnapshotFixture(filename);
  {
    using copy = new DatabaseSync(filename);
    copy
      .prepare(
        "UPDATE sync_records SET record_id = ? WHERE account_binding = 'alpha' AND revision = 1",
      )
      .run("\uFFFD");
    copy.exec(
      "UPDATE sync_meal_item_owners SET meal_id = CAST(X'FF' AS TEXT) WHERE account_binding = 'alpha'",
    );
    expect(copy.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  }
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    "A meal item ownership claim is missing or wrong",
  );
});

test("rejects a partial account restore point without printing any account data", async () => {
  writeSnapshotFixture(filename);
  {
    using copy = new DatabaseSync(filename);
    copy.exec(`PRAGMA ignore_check_constraints = ON;
      UPDATE sync_accounts SET restored_revision = 0 WHERE account_binding = 'alpha'`);
  }
  await expect(verifySyncSnapshot(filename)).rejects.toThrow(
    "An account restore point is incomplete",
  );
});

test.skipIf(process.platform === "win32")(
  "rejects aliases and sidecars before reading a snapshot",
  async () => {
    writeSnapshotFixture(filename);
    const symlink = join(directory, "symlink.sqlite");
    const hardlink = join(directory, "hardlink.sqlite");
    symlinkSync(filename, symlink);
    await expect(verifySyncSnapshot(symlink)).rejects.toThrow("regular sync snapshot");
    linkSync(filename, hardlink);
    await expect(verifySyncSnapshot(hardlink)).rejects.toThrow("single link");
    await expect(verifySyncSnapshot(filename)).rejects.toThrow("single link");
    rmSync(hardlink);
    writeFileSync(`${filename}-wal`, "synthetic sidecar");
    await expect(verifySyncSnapshot(filename)).rejects.toThrow("SQLite sidecar");
    expect(readFileSync(`${filename}-wal`, "utf8")).toBe("synthetic sidecar");
  },
);

test("refuses a WAL-format snapshot even when the sidecars are absent", async () => {
  writeSnapshotFixture(filename);
  {
    using source = new DatabaseSync(filename);
    source.exec("PRAGMA journal_mode = WAL");
  }
  expect(readdirSync(directory)).toEqual(["account-sync.sqlite"]);
  await expect(verifySyncSnapshot(filename)).rejects.toThrow("rollback-journal SQLite snapshot");
  expect(readdirSync(directory)).toEqual(["account-sync.sqlite"]);
});

test("looks up a live weigh-in by account and ID without exposing opaque fields or writing", () => {
  const id = "reading-\uFFFD";
  const localDay = "2026-11-11";
  const occurredAt = Date.parse("2026-11-10T23:30:00Z");
  const content = { id, localDay, occurredAt, kg: 80.002, future: { privateLabel: "opaque" } };
  {
    using store = openSyncStore(filename);
    const alpha = sessionFor(store.createAccount("alpha-\uFFFD", "alpha-history"));
    const beta = sessionFor(store.createAccount("beta", "beta-history"));
    const reading: Submission = {
      kind: "weigh-in",
      op: "put",
      id,
      submissionId: "reading",
      baseRevision: null,
      content,
    };
    expect(push(store, alpha, reading).results).toMatchObject([
      { status: "accepted", revision: 1 },
    ]);
    expect(
      push(store, beta, { ...reading, content: { ...content, kg: 73.125 } }).results,
    ).toMatchObject([{ status: "accepted", revision: 1 }]);
    expect(
      push(store, alpha, {
        ...reading,
        submissionId: "edited",
        baseRevision: 1,
        content: { ...content, kg: 81.003 },
      }).results,
    ).toMatchObject([{ status: "accepted", revision: 2 }]);
    expect(
      push(store, alpha, put(id, "different-kind", null, mealContent("dish"))).results,
    ).toMatchObject([{ status: "accepted", revision: 3 }]);
  }
  {
    using store = openSyncStore(filename, { applyContent: applyRecordContent });
    const before = readFileSync(filename);
    expect(store.readWeighIn("alpha-\uFFFD", id)).toEqual({
      id,
      localDay,
      occurredAt,
      kg: 81.003,
      revision: 2,
    });
    expect(store.readWeighIn("beta", id)).toEqual({
      id,
      localDay,
      occurredAt,
      kg: 73.125,
      revision: 1,
    });
    expect(store.readWeighIn("missing-account", id)).toBeNull();
    expect(store.readWeighIn("alpha-\uFFFD", "missing-reading")).toBeNull();
    expect(store.readWeighIn("alpha-\uD800", id)).toBeNull();
    expect(store.readWeighIn("alpha-\uFFFD", "reading-\uD800")).toBeNull();
    expect(readFileSync(filename)).toEqual(before);
    const alpha = sessionFor(store.history("alpha-\uFFFD"));
    expect(alpha.revision).toBe(3);
    expect(pull(store, alpha).changes).toMatchObject([
      { kind: "weigh-in", id, revision: 2, content: { future: content.future } },
      { kind: "meal", id, revision: 3 },
    ]);
    expect(
      push(store, alpha, {
        kind: "weigh-in",
        op: "delete",
        id,
        submissionId: "delete-reading",
        baseRevision: 2,
      }).results,
    ).toMatchObject([{ status: "accepted", revision: 4 }]);
  }
  {
    using store = openSyncStore(filename);
    expect(store.readWeighIn("alpha-\uFFFD", id)).toBeNull();
    expect(store.readWeighIn("beta", id)?.kg).toBe(73.125);
  }
});

test("refuses malformed SQLite text that the JavaScript bridge aliases to a valid ID", () => {
  const id = "reading-\uFFFD";
  const content = { id, localDay: "2026-02-01", occurredAt: 1, kg: 80 };
  using store = openSyncStore(filename, { applyContent: applyRecordContent });
  const account = sessionFor(store.createAccount("alpha", "alpha-history"));
  expect(
    push(store, account, {
      kind: "weigh-in",
      op: "put",
      id,
      submissionId: "reading",
      baseRevision: null,
      content,
    }).results,
  ).toMatchObject([{ status: "accepted", revision: 1 }]);
  expect(store.readWeighIn("alpha", id)).toEqual({ ...content, revision: 1 });

  using raw = new DatabaseSync(filename);
  const [prefix, suffix] = JSON.stringify(content).split("\uFFFD");
  if (prefix === undefined || suffix === undefined) throw new Error("Expected a Unicode fixture");
  const invalidText = Buffer.concat([
    Buffer.from(prefix),
    Buffer.from([0xff]),
    Buffer.from(suffix),
  ]);
  raw
    .prepare("UPDATE sync_records SET content = CAST(? AS TEXT) WHERE record_id = ?")
    .run(invalidText, id);
  expect(raw.prepare("SELECT content FROM sync_records").get()?.content).toBe(
    JSON.stringify(content),
  );
  const before = readFileSync(filename);
  expect(() => store.readWeighIn("alpha", id)).toThrow("Invalid stored weigh-in");
  expect(() => store.readWeighInRange("alpha", content.localDay, content.localDay)).toThrow(
    /^Invalid stored weigh-in range$/,
  );
  expect(readFileSync(filename)).toEqual(before);
});

test("reads inclusive captured weigh-in days through a bounded account cursor", () => {
  using store = openSyncStore(filename, { applyContent: applyRecordContent });
  const firstDay = "2026-11-04";
  const lastDay = "2026-11-12";
  const alpha = sessionFor(store.createAccount("alpha", "shared-history"));
  const other = sessionFor(store.createAccount("ALPHA", "shared-history"));
  const first = {
    id: "reading-1",
    localDay: firstDay,
    occurredAt: Date.parse("2026-11-05T02:15:00Z"),
    kg: 79.125,
  };
  const last = {
    id: "reading-2",
    localDay: lastDay,
    occurredAt: Date.parse("2026-11-11T23:30:00Z"),
    kg: 78.25,
  };
  const outside = { ...last, id: "outside", localDay: "2026-11-13" };
  function weight(content: typeof first, submissionId = content.id): Submission {
    return {
      kind: "weigh-in",
      id: content.id,
      op: "put",
      submissionId,
      baseRevision: null,
      content,
    };
  }
  const unrelated = Array.from({ length: 33 }, (_, index) => {
    const id = `meal-${index}`;
    return put(id, id, null, capturedMealForDay(id));
  });
  for (const account of [alpha, other]) {
    const reading = account === alpha ? first : { ...first, kg: 63 };
    const results = push(
      store,
      account,
      ...unrelated,
      weight(reading),
      weight(last),
      weight(outside),
    );
    expect(results.results.map(({ status }) => status)).toEqual(Array(36).fill("accepted"));
  }

  const before = readFileSync(filename);
  const empty = store.readWeighInRange("alpha", firstDay, lastDay);
  expect(empty).toEqual({
    weighIns: [],
    revision: 36,
    next: {
      accountBinding: "alpha",
      firstDay,
      lastDay,
      lineage: "shared-history",
      revision: 36,
      afterRevision: 32,
    },
  });
  const cursor = empty?.next;
  if (!cursor) throw new Error("Expected a sparse page with a continuation");
  expect(store.readWeighInRange("alpha", firstDay, lastDay, cursor)).toEqual({
    weighIns: [
      { ...first, revision: 34 },
      { ...last, revision: 35 },
    ],
    revision: 36,
    next: null,
  });
  expect(store.readWeighInRange("Alpha", firstDay, lastDay)).toBeNull();
  expect(() => store.readWeighInRange("ALPHA", firstDay, lastDay, cursor)).toThrow(
    /^Stale weigh-in range cursor$/,
  );
  expect(() => store.readWeighInRange("alpha", firstDay, firstDay, cursor)).toThrow(
    /^Stale weigh-in range cursor$/,
  );
  expect(() => store.readWeighInRange("alpha", lastDay, firstDay)).toThrow(
    /^Invalid captured weigh-in range$/,
  );
  expect(readFileSync(filename)).toEqual(before);

  expect(
    push(store, other, { ...weight(first, "edit-other"), baseRevision: 34 }).results,
  ).toMatchObject([{ status: "accepted", revision: 37 }]);
  expect(store.readWeighInRange("alpha", firstDay, lastDay, cursor)?.weighIns).toHaveLength(2);
  expect(
    push(
      store,
      alpha,
      { ...weight({ ...first, localDay: outside.localDay }, "moved"), baseRevision: 34 },
      { kind: "weigh-in", id: last.id, op: "delete", submissionId: "deleted", baseRevision: 35 },
    ).results,
  ).toMatchObject([
    { status: "accepted", revision: 37 },
    { status: "accepted", revision: 38 },
  ]);
  expect(() => store.readWeighInRange("alpha", firstDay, lastDay, cursor)).toThrow(
    /^Stale weigh-in range cursor$/,
  );
  const movedCursor = store.readWeighInRange("alpha", firstDay, lastDay)?.next;
  if (!movedCursor) throw new Error("Expected a continuation after the move");
  expect(store.readWeighInRange("alpha", firstDay, lastDay, movedCursor)).toEqual({
    weighIns: [],
    revision: 38,
    next: null,
  });

  using raw = new DatabaseSync(filename);
  raw
    .prepare("UPDATE sync_accounts SET lineage = ? WHERE account_binding = ?")
    .run("restored-history", "alpha");
  expect(() => store.readWeighInRange("alpha", firstDay, lastDay, movedCursor)).toThrow(
    /^Stale weigh-in range cursor$/,
  );
});

test.each([
  ["a revision beyond account history", "UPDATE main.sync_records SET revision = 20"],
  ["a missing account", "DELETE FROM main.sync_accounts"],
  [
    "a non-text field in an incompatible store",
    `CREATE TABLE copied_records (
       account_binding TEXT, revision INTEGER, kind TEXT, record_id TEXT, content ANY
     ) STRICT;
     INSERT INTO copied_records
       SELECT account_binding, revision, kind, record_id, CAST(content AS BLOB)
       FROM main.sync_records;
     DROP TABLE main.sync_records;
     ALTER TABLE copied_records RENAME TO sync_records;`,
  ],
])("rejects a saved weigh-in with %s", (_scenario, fixtureSql) => {
  using store = openSyncStore(filename, { applyContent: applyRecordContent });
  const account = sessionFor(store.createAccount("alpha", "alpha-history"));
  const id = "reading";
  const content = { id, localDay: "2026-02-01", occurredAt: 1, kg: 80 };
  expect(
    push(store, account, {
      kind: "weigh-in",
      op: "put",
      id,
      submissionId: "valid-reading",
      baseRevision: null,
      content,
    }).results,
  ).toMatchObject([{ status: "accepted", revision: 1 }]);
  expect(store.readWeighIn("alpha", id)).toEqual({ ...content, revision: 1 });

  using fixture = new DatabaseSync(filename, { enableForeignKeyConstraints: false });
  fixture.exec(fixtureSql);
  const before = readFileSync(filename);
  expect(() => store.readWeighIn("alpha", id)).toThrow("Invalid stored weigh-in");
  expect(readFileSync(filename)).toEqual(before);
});

test.each([{ id: "different" }, { localDay: "2026-02-30" }, { occurredAt: 1.25 }, { kg: 0 }])(
  "rejects malformed stored weigh-in data %j without returning it",
  (override) => {
    using store = openSyncStore(filename);
    const account = sessionFor(store.createAccount("alpha", "alpha-history"));
    const id = "reading";
    expect(
      push(store, account, {
        kind: "weigh-in",
        op: "put",
        id,
        submissionId: "legacy-reading",
        baseRevision: null,
        content: { id, localDay: "2026-02-01", occurredAt: 1, kg: 80, ...override },
      }).results,
    ).toMatchObject([{ status: "accepted", revision: 1 }]);
    const before = readFileSync(filename);
    expect(() => store.readWeighIn("alpha", id)).toThrow("Invalid stored weigh-in");
    expect(readFileSync(filename)).toEqual(before);
  },
);

test("replays canonical receipt outcomes after reopening the store and reserves used IDs", () => {
  let firstResult: unknown;
  let oldConflict: unknown;
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.createAccount("alpha", "history-alpha"));
    if (process.platform !== "win32") expect(statSync(filename).mode & 0o777).toBe(0o600);
    firstResult = push(
      store,
      session,
      put("breakfast", "first", null, { name: "Oats", extra: { a: 1, b: 2 } }),
    );
    oldConflict = push(store, session, put("breakfast", "conflict", null, { name: "Toast" }));
    expect(oldConflict).toMatchObject({
      results: [{ status: "conflict", reason: "exists", current: { revision: 1 } }],
    });
    expect(
      push(store, session, put("breakfast", "update", 1, { name: "Porridge" })).results,
    ).toEqual([{ status: "accepted", submissionId: "update", revision: 2 }]);
  }
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.history("alpha"));
    expect(
      push(
        store,
        session,
        put("breakfast", "first", null, { extra: { b: 2, a: 1 }, name: "Oats" }),
      ),
    ).toEqual(firstResult);
    expect(push(store, session, put("breakfast", "conflict", null, { name: "Toast" }))).toEqual(
      oldConflict,
    );
    expect(
      push(store, session, put("breakfast", "first", null, { name: "Different" })).results,
    ).toMatchObject([{ status: "rejected", code: "submission-reused" }]);
    expect(push(store, session, put("breakfast", "same", 1, { name: "Porridge" })).results).toEqual(
      [{ status: "accepted", submissionId: "same", revision: 2 }],
    );
    expect(
      push(store, session, put("breakfast", "already-saved", 2, { name: "Porridge" })).results,
    ).toEqual([{ status: "accepted", submissionId: "already-saved", revision: 2 }]);
    expect(store.history("alpha")?.revision).toBe(2);
    expectWireError(
      () =>
        push(
          store,
          session,
          put("lunch", "new-meal", null, { name: "Soup" }),
          put("breakfast", "future", 3, { name: "Porridge" }),
        ),
      "cursor-reset",
    );
    expect(store.history("alpha")?.revision).toBe(2);
    expect(pull(store, session).changes.map((record) => record.revision)).toEqual([2]);
  }
});

test("uses current base revisions across connections and serves ordered pull pages", () => {
  using first = openSyncStore(filename);
  using second = openSyncStore(filename);
  const writer = sessionFor(first.createAccount("alpha", "history-alpha"));
  expect(push(first, writer, put("lunch", "first", null, { name: "Soup" })).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  const concurrent = sessionFor(second.history("alpha"));
  expect(push(first, writer, put("lunch", "next", 1, { name: "Stew" })).results).toMatchObject([
    { status: "accepted", revision: 2 },
  ]);
  expect(
    push(second, concurrent, put("lunch", "stale", 1, { name: "Salad" })).results,
  ).toMatchObject([
    { status: "conflict", reason: "stale", current: { revision: 2, content: { name: "Stew" } } },
  ]);
  expect(
    push(second, concurrent, put("lunch", "rebase", 2, { name: "Salad" })).results,
  ).toMatchObject([{ status: "accepted", revision: 3 }]);

  push(
    first,
    writer,
    put("small-meal", "additional", null, {}),
    put("other-meal", "extra", null, {}),
  );
  const firstPage = pull(second, concurrent, 0, 2);
  const finalPage = pull(second, concurrent, firstPage.cursor, 2);
  expect(firstPage).toMatchObject({
    cursor: 4,
    hasMore: true,
    changes: [{ revision: 3 }, { revision: 4 }],
  });
  expect(finalPage).toMatchObject({ cursor: 5, hasMore: false, changes: [{ revision: 5 }] });
  expect(pull(first, writer, finalPage.cursor)).toMatchObject({
    cursor: 5,
    hasMore: false,
    changes: [],
  });
});

test("persists deletions and prevents a stale client from bringing back a tombstoned ID", () => {
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.createAccount("alpha", "history-alpha"));
    push(store, session, put("snack", "initial", null, { name: "Pear" }));
    expect(push(store, session, remove("snack", "delete", 1)).results).toMatchObject([
      { status: "accepted", revision: 2 },
    ]);
  }
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.history("alpha"));
    expect(
      push(store, session, put("snack", "recreate", null, { name: "Pear" })).results,
    ).toMatchObject([
      { status: "conflict", reason: "deleted", current: { state: "deleted", revision: 2 } },
    ]);
    expect(push(store, session, remove("snack", "repeat", 1)).results).toMatchObject([
      { status: "accepted", revision: 2 },
    ]);
    expectWireError(
      () => push(store, session, remove("snack", "future-delete", 3)),
      "cursor-reset",
    );
    expect(push(store, session, put("missing", "missing-base", 2, {})).results).toMatchObject([
      { status: "conflict", reason: "stale", current: null },
    ]);
    expect(
      push(store, session, remove("never-uploaded", "delete-never-uploaded", null)).results,
    ).toMatchObject([{ status: "accepted", revision: 3 }]);
    expect(pull(store, session)).toMatchObject({
      cursor: 3,
      changes: [
        { state: "deleted", id: "snack", revision: 2 },
        { state: "deleted", id: "never-uploaded", revision: 3 },
      ],
    });
  }
});

test("requires a record projector before creating sync storage", () => {
  expect(() => openValidatedSyncStore(filename, {} as SyncStoreOptions)).toThrow(
    /needs record validation/,
  );
});

test("replays creation and deletion receipts after a second writer tombstones the meal", () => {
  const account = "alpha";
  const mealId = "snack";
  const create = put(mealId, "new-snack", null, capturedMeal(mealId, "Pear"));
  const deletion = remove(mealId, "remove-snack", 1);
  const options = { applyContent: applyRecordContent };

  {
    using first = openSyncStore(filename, options);
    using second = openSyncStore(filename, options);
    const owner = sessionFor(first.createAccount(account, "history-alpha"));
    expect(push(first, owner, create).results).toEqual([
      { status: "accepted", submissionId: "new-snack", revision: 1 },
    ]);
    const otherDevice = sessionFor(second.history(account));
    expect(push(second, otherDevice, deletion).results).toEqual([
      { status: "accepted", submissionId: "remove-snack", revision: 2 },
    ]);
  }

  using reopened = openSyncStore(filename, options);
  const owner = sessionFor(reopened.history(account));
  expect(push(reopened, owner, create).results).toEqual([
    { status: "accepted", submissionId: "new-snack", revision: 1 },
  ]);
  expect(
    push(reopened, owner, put(mealId, "new-snack", null, capturedMeal(mealId, "Apple"))).results,
  ).toMatchObject([{ status: "rejected", code: "submission-reused" }]);
  expect(
    push(reopened, owner, put(mealId, "stale-edit", 1, capturedMeal(mealId, "Banana"))).results,
  ).toMatchObject([
    { status: "conflict", reason: "deleted", current: { state: "deleted", revision: 2 } },
  ]);
  expect(push(reopened, owner, remove(mealId, "remove-snack", 2)).results).toMatchObject([
    { status: "rejected", code: "submission-reused" },
  ]);
  expect(push(reopened, owner, deletion).results).toEqual([
    { status: "accepted", submissionId: "remove-snack", revision: 2 },
  ]);
  expect(reopened.history(account)?.revision).toBe(2);
  expect(reopened.readMeal(account, mealId)).toBeNull();
  expect(pull(reopened, owner, 1)).toMatchObject({
    cursor: 2,
    hasMore: false,
    changes: [{ kind: "meal", id: mealId, state: "deleted", revision: 2 }],
  });
});

test("rejects impossible base revisions for missing records before processing a batch", () => {
  using store = openSyncStore(filename);
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  expectWireError(
    () => push(store, session, put("first", "add", null, {}), put("missing", "future", 1, {})),
    "cursor-reset",
  );
  expect(store.history("alpha")?.revision).toBe(0);
  expect(pull(store, session).changes).toEqual([]);
});

test("checks every claimed revision against the state before any write in the batch", () => {
  using store = openSyncStore(filename);
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  push(store, session, put("a", "seed-a", null, { name: "A" }), put("b", "seed-b", null, {}));
  const moveA = put("a", "first-edit", 1, { name: "Updated" });
  const impossibleBase = put("a", "next-edit", 2, { name: "Updated" });
  expectWireError(() => push(store, session, moveA, impossibleBase), "cursor-reset");
  expect(store.history("alpha")?.revision).toBe(2);
  expect(pull(store, session).changes[0]).toMatchObject({
    id: "a",
    revision: 1,
    content: { name: "A" },
  });
});

test("rejects a tombstone whose record ID cannot fit a pull page", () => {
  using store = openSyncStore(filename);
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  const id = "x".repeat(maxSyncEnvelopeBytes);
  expect(push(store, session, remove(id, "oversized", null)).results).toMatchObject([
    { status: "rejected", code: "invalid-content" },
  ]);
  expect(store.history("alpha")?.revision).toBe(0);
  expect(pull(store, session).changes).toEqual([]);
});

test("re-adds a favourite when the client has observed its tombstone", () => {
  using store = openSyncStore(filename, { applyContent: applyRecordContent });
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  const content = { provider: "local", sourceId: "food-1" };
  const id = favoriteRecordId(content.provider, content.sourceId);
  const save = (submissionId: string, base: number | null): Submission => ({
    ...put(id, submissionId, base, content),
    kind: "favorite",
  });
  expect(push(store, session, save("first", null)).results).toMatchObject([{ revision: 1 }]);
  expect(
    push(store, session, { ...remove(id, "remove", 1), kind: "favorite" }).results,
  ).toMatchObject([{ revision: 2 }]);
  for (const base of [null, 1]) {
    expect(push(store, session, save(`stale-${base}`, base)).results).toMatchObject([
      { status: "conflict", reason: "deleted" },
    ]);
  }
  expect(push(store, session, save("re-add", 2)).results).toMatchObject([
    { status: "accepted", revision: 3 },
  ]);
  expect(pull(store, session).changes).toMatchObject([
    { state: "live", kind: "favorite", content },
  ]);
});

test("scopes record history, revisions, and receipts to the authenticated account", () => {
  using store = openSyncStore(filename);
  const alpha = sessionFor(store.createAccount("alpha", "shared-name"));
  const beta = sessionFor(store.createAccount("beta", "shared-name"));
  push(store, alpha, put("meal", "shared-id", null, { name: "Alpha" }));
  expect(push(store, beta, put("meal", "shared-id", null, { name: "Beta" })).results).toMatchObject(
    [{ status: "accepted", revision: 1 }],
  );
  expectWireError(
    () => store.pull("alpha", beta, { ...syncScope(beta), cursor: 0 }),
    "unauthorized",
  );
  expectWireError(
    () =>
      store.push("alpha", beta, {
        ...syncScope(beta),
        submissions: [put("meal", "disallowed", 1, {})],
      }),
    "unauthorized",
  );
  expectWireError(
    () =>
      store.push("alpha", alpha, {
        release: alpha.release,
        lineage: alpha.lineage,
        accountBinding: "beta",
        submissions: [put("meal", "disallowed", 1, {})],
      }),
    "account-changed",
  );
  const forged = sessionFor({
    accountBinding: "missing",
    lineage: "shared-name",
    revision: 0,
    restoredFrom: null,
  });
  expectWireError(() => pull(store, forged), "unauthorized");
  expect(pull(store, alpha).changes).toMatchObject([{ content: { name: "Alpha" } }]);
  expect(pull(store, beta).changes).toMatchObject([{ content: { name: "Beta" } }]);
});

test("claims items within one account until their owner edits or deletes the meal", () => {
  using store = openSyncStore(filename);
  using concurrent = openSyncStore(filename);
  const alpha = sessionFor(store.createAccount("alpha", "history-alpha"));
  const beta = sessionFor(store.createAccount("beta", "history-beta"));
  const firstMeal = mealContent("moving-item", "retained-item");
  expect(push(store, alpha, put("first", "initial", null, firstMeal)).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  expect(push(store, beta, put("other-account", "initial", null, firstMeal)).results).toMatchObject(
    [{ status: "accepted", revision: 1 }],
  );
  expect(push(concurrent, alpha, put("first", "same", 1, firstMeal)).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  push(store, alpha, put("second", "second-initial", null, mealContent("other-item")));

  const conflicting = put("second", "conflicting", 2, mealContent("free-item", "moving-item"));
  const rejected = push(concurrent, alpha, conflicting);
  expect(rejected.results).toMatchObject([{ status: "rejected", code: "invalid-content" }]);
  expect(
    push(store, alpha, put("third", "still-owned", null, mealContent("other-item"))).results,
  ).toMatchObject([{ status: "rejected", code: "invalid-content" }]);
  expect(
    push(
      store,
      alpha,
      put("third", "duplicate-in-meal", null, mealContent("free-item", "free-item")),
    ).results,
  ).toMatchObject([{ status: "rejected", code: "invalid-content" }]);
  expect(
    push(store, alpha, put("third", "unclaimed", null, mealContent("free-item"))).results,
  ).toMatchObject([{ status: "accepted", revision: 3 }]);
  expect(
    push(store, alpha, put("first", "releases-item", 1, mealContent("retained-item"))).results,
  ).toMatchObject([{ status: "accepted", revision: 4 }]);
  expect(push(concurrent, alpha, conflicting)).toEqual(rejected);
  expect(
    push(concurrent, alpha, put("second", "move-item", 2, mealContent("moving-item"))).results,
  ).toMatchObject([{ status: "accepted", revision: 5 }]);
  push(store, alpha, remove("second", "delete-second", 5));
  expect(
    push(
      concurrent,
      alpha,
      put("third", "moves-after-delete", 3, mealContent("free-item", "moving-item")),
    ).results,
  ).toMatchObject([{ status: "accepted", revision: 7 }]);
  expect(pull(store, beta).changes).toMatchObject([{ id: "other-account", content: firstMeal }]);
});

test("upgrades a v1 file without changing revisions or terminal receipts", () => {
  const submitted = put("first", "initial", null, mealContent("saved-item"));
  let receipt: unknown;
  {
    using store = openSyncStore(filename);
    const alpha = sessionFor(store.createAccount("alpha", "history-alpha"));
    const beta = sessionFor(store.createAccount("beta", "history-beta"));
    receipt = push(store, alpha, submitted);
    push(store, alpha, put("deleted", "deleted-put", null, mealContent("released-item")));
    push(store, alpha, remove("deleted", "deleted-remove", 2));
    push(store, beta, put("beta-meal", "beta-put", null, mealContent("saved-item")));
  }
  {
    using old = new DatabaseSync(filename);
    candidateV1(old);
  }
  using upgraded = openSyncStore(filename);
  using inspected = new DatabaseSync(filename);
  const alpha = sessionFor(upgraded.history("alpha"));
  expect(alpha.revision).toBe(3);
  expect(inspected.prepare("PRAGMA user_version").get()?.user_version).toBe(2);
  expect(
    inspected.prepare("SELECT * FROM sync_meal_item_owners ORDER BY account_binding").all(),
  ).toEqual([
    { account_binding: "alpha", item_id: "saved-item", meal_id: "first" },
    { account_binding: "beta", item_id: "saved-item", meal_id: "beta-meal" },
  ]);
  expect(push(upgraded, alpha, submitted)).toEqual(receipt);
  expect(
    push(upgraded, alpha, put("second", "collision", null, mealContent("saved-item"))).results,
  ).toMatchObject([{ status: "rejected", code: "invalid-content" }]);
  expect(
    push(upgraded, alpha, put("second", "available", null, mealContent("released-item"))).results,
  ).toMatchObject([{ status: "accepted", revision: 4 }]);
});

test("leaves a v1 file intact when an existing item ID has two live owners", () => {
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.createAccount("alpha", "history-alpha"));
    push(store, session, put("first", "initial-a", null, mealContent("shared")));
    push(store, session, put("second", "initial-b", null, mealContent("different")));
  }
  {
    using old = new DatabaseSync(filename);
    candidateV1(old);
    old
      .prepare("UPDATE sync_records SET content = ? WHERE record_id = 'second'")
      .run(JSON.stringify(mealContent("shared")));
  }
  const before = readFileSync(filename);
  expect(() => openSyncStore(filename)).toThrow(
    "A stored meal item ID already belongs to another meal",
  );
  expect(readFileSync(filename)).toEqual(before);
  using inspected = new DatabaseSync(filename, { readOnly: true });
  expect(inspected.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
  expect(
    inspected.prepare("SELECT name FROM sqlite_schema WHERE name = 'sync_meal_item_owners'").get(),
  ).toBeUndefined();
  expect(
    inspected.prepare("SELECT revision FROM sync_accounts WHERE account_binding = 'alpha'").get()
      ?.revision,
  ).toBe(2);
});

test("the upgraded index also constrains a statement prepared before the migration", () => {
  {
    using store = openSyncStore(filename);
    const alpha = sessionFor(store.createAccount("alpha", "history-alpha"));
    push(store, alpha, put("first", "first-put", null, mealContent("claimed")));
  }
  using old = new DatabaseSync(filename);
  candidateV1(old);
  const oldWrite = old.prepare(`
    INSERT INTO sync_records (account_binding, revision, kind, record_id, content)
    VALUES ('alpha', 2, 'meal', 'second', ?)
    ON CONFLICT (account_binding, kind, record_id) DO UPDATE SET
      revision = excluded.revision, content = excluded.content
  `);
  using upgraded = openSyncStore(filename);
  old.exec("BEGIN IMMEDIATE");
  try {
    expect(() => oldWrite.run(JSON.stringify(mealContent("claimed")))).toThrow(/unique/i);
    oldWrite.run(JSON.stringify(mealContent("available")));
    expect(
      old.prepare("SELECT meal_id FROM sync_meal_item_owners WHERE item_id = 'available'").get()
        ?.meal_id,
    ).toBe("second");
  } finally {
    old.exec("ROLLBACK");
  }
  const alpha = sessionFor(upgraded.history("alpha"));
  expect(pull(upgraded, alpha).changes).toMatchObject([{ id: "first" }]);
});

test.skipIf(process.platform === "win32")(
  "rejects existing files with group or other permissions without changing them",
  () => {
    {
      using store = openSyncStore(filename);
      store.createAccount("alpha", "history-alpha");
    }
    const before = readFileSync(filename);
    for (const permissions of [0o640, 0o602]) {
      chmodSync(filename, permissions);
      expect(() => openSyncStore(filename)).toThrow(
        "A sync database must have private file permissions",
      );
      expect(statSync(filename).mode & 0o777).toBe(permissions);
      expect(readFileSync(filename)).toEqual(before);
    }
  },
);

test("fences old sessions on a restored database and a lineage change", () => {
  const backup = join(directory, "before-restore.sqlite");
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.createAccount("alpha", "history-alpha"));
    push(store, session, put("meal", "first", null, { name: "Initial" }));
  }
  copyFileSync(filename, backup);
  let newer: NegotiatedSync | undefined;
  {
    using store = openSyncStore(filename);
    const session = sessionFor(store.history("alpha"));
    push(store, session, put("meal", "second", 1, { name: "Newer" }));
    newer = sessionFor(store.history("alpha"));
  }
  copyFileSync(backup, filename);
  using store = openSyncStore(filename);
  const restored = sessionFor(store.history("alpha"));
  expectWireError(() => pull(store, restored, 2), "cursor-reset");
  expectWireError(() => pull(store, newer, 0), "cursor-reset");
  expectWireError(() => push(store, newer, put("meal", "stale-device", 1, {})), "cursor-reset");
  using recovery = new DatabaseSync(filename);
  recovery.exec(
    "UPDATE sync_accounts SET lineage = 'history-recovered', restored_lineage = 'history-alpha', restored_revision = 1",
  );
  expectWireError(() => pull(store, restored), "lineage-changed");
  expectWireError(
    () => push(store, restored, put("meal", "old-lineage", 1, {})),
    "lineage-changed",
  );
  const current = sessionFor(store.history("alpha"));
  expect(current).toMatchObject({
    lineage: "history-recovered",
    restoredFrom: { lineage: "history-alpha", revision: 1 },
  });
  expect(pull(store, current).changes).toMatchObject([
    { content: { name: "Initial" }, revision: 1 },
  ]);
});

test("rolls back the entire batch if a receipt insert fails after writing its change", () => {
  using store = openSyncStore(filename);
  using db = new DatabaseSync(filename);
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  db.exec(`
    CREATE TRIGGER synthetic_write_failure BEFORE INSERT ON sync_receipts
    WHEN NEW.submission_id = 'second' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;
  `);
  const uploads = [
    put("lunch", "first", null, mealContent("lunch-item")),
    put("dinner", "second", null, mealContent("dinner-item")),
  ];
  expect(() => push(store, session, ...uploads)).toThrow("synthetic failure");
  expect(store.history("alpha")?.revision).toBe(0);
  expect(pull(store, session).changes).toEqual([]);
  expect(db.prepare("SELECT COUNT(*) AS count FROM sync_receipts").get()?.count).toBe(0);
  expect(db.prepare("SELECT COUNT(*) AS count FROM sync_meal_item_owners").get()?.count).toBe(0);
  db.exec("DROP TRIGGER synthetic_write_failure");
  expect(push(store, session, ...uploads).results).toMatchObject([
    { status: "accepted", revision: 1 },
    { status: "accepted", revision: 2 },
  ]);
  expect(db.prepare("PRAGMA quick_check").get()?.quick_check).toBe("ok");
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

test("retains the account state while a second SQLite writer holds a lock", () => {
  using store = openSyncStore(filename);
  using competing = new DatabaseSync(filename);
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  const submission = put("meal", "after-lock", null, { name: "Fruit" });
  competing.exec("BEGIN IMMEDIATE");
  try {
    expect(() => push(store, session, submission)).toThrow(/locked/i);
    expect(store.history("alpha")?.revision).toBe(0);
    expect(pull(store, session).changes).toEqual([]);
  } finally {
    competing.exec("ROLLBACK");
  }
  expect(push(store, session, submission).results).toEqual([
    { status: "accepted", submissionId: "after-lock", revision: 1 },
  ]);
});

test("receipts distinguish domain validation from unexpected projection errors", () => {
  using store = openSyncStore(filename, {
    applyContent({ key, release, current, submitted }) {
      expect(release).toBe("0.1");
      if (key.id === "invalid") throw new InvalidSyncContent("Missing synthetic field");
      if (key.id === "interrupted") throw new Error("Projection interrupted");
      return { ...current, ...submitted };
    },
  });
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  expect(
    push(
      store,
      session,
      put("normal", "first", null, { name: "Toast", future: true }),
      put("invalid", "invalid", null, {}),
    ).results,
  ).toMatchObject([
    { status: "accepted", revision: 1 },
    { status: "rejected", code: "invalid-content", message: "Missing synthetic field" },
  ]);
  expect(push(store, session, put("normal", "update", 1, { name: "Bagel" })).results).toMatchObject(
    [{ status: "accepted", revision: 2 }],
  );
  expect(() =>
    push(
      store,
      session,
      put("normal", "discard", 2, { name: "Discarded" }),
      put("interrupted", "interrupted", null, {}),
    ),
  ).toThrow("Projection interrupted");
  expect(pull(store, session, 1)).toMatchObject({
    changes: [{ revision: 2, content: { name: "Bagel", future: true } }],
  });
});

test("bounds serialized pull and push responses while retaining full conflict receipts", () => {
  using store = openSyncStore(filename);
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  const content = { note: "x".repeat(384 * 1024) };
  const ids = ["x", "y", "z"];
  for (const id of ids) push(store, session, put(id, `first-${id}`, null, content));
  push(store, session, remove("gone", "delete-gone", null));
  const requests = [
    ...ids.map((id) => put(id, `conflict-${id}`, null, {})),
    put("gone", "conflict-gone", null, {}),
  ];
  const response = push(store, session, ...requests);
  expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(maxSyncEnvelopeBytes);
  expect(response.results).toMatchObject([
    {
      status: "conflict",
      submissionId: "conflict-x",
      reason: "exists",
      current: { state: "unavailable", kind: "meal", id: "x", revision: 1 },
    },
    { status: "conflict", submissionId: "conflict-y", current: { state: "live", id: "y" } },
    { status: "conflict", submissionId: "conflict-z", current: { state: "live", id: "z" } },
    {
      status: "conflict",
      submissionId: "conflict-gone",
      reason: "deleted",
      current: { state: "deleted", id: "gone" },
    },
  ]);
  expect(push(store, session, ...requests)).toEqual(response);
  expect(push(store, session, put("x", "conflict-x", null, {})).results).toMatchObject([
    { current: { state: "live", content } },
  ]);
  const firstPage = pull(store, session, 0, 500);
  expect(firstPage).toMatchObject({ cursor: 2, hasMore: true });
  const secondPage = pull(store, session, firstPage.cursor, 500);
  expect(secondPage).toMatchObject({ cursor: 4, hasMore: false });
  for (const page of [firstPage, secondPage]) {
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(maxSyncEnvelopeBytes);
  }
});

test("rejects projected records too large to fit a pull page and leaves existing SQLite files alone", () => {
  {
    using store = openSyncStore(filename, {
      applyContent: () => ({ name: "x".repeat(maxSyncEnvelopeBytes) }),
    });
    const session = sessionFor(store.createAccount("alpha", "history-alpha"));
    expect(push(store, session, put("meal", "large", null, {})).results).toMatchObject([
      { status: "rejected", code: "invalid-content" },
    ]);
    expect(pull(store, session)).toMatchObject({ cursor: 0, changes: [] });
  }
  const unrelated = join(directory, "private-diary.sqlite");
  using existing = new DatabaseSync(unrelated);
  if (process.platform !== "win32") chmodSync(unrelated, 0o600);
  existing.exec("CREATE TABLE private_records (id TEXT PRIMARY KEY)");
  expect(() => openSyncStore(unrelated)).toThrow("Unsupported sync database");
  expect(existing.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([
    { name: "private_records" },
  ]);
});

test("gives a stale writer the current record even if the old payload fails projection", () => {
  using store = openSyncStore(filename, {
    applyContent({ submitted }) {
      if (submitted.oldUnsupportedField === true) throw new InvalidSyncContent("Unsupported field");
      return submitted;
    },
  });
  const session = sessionFor(store.createAccount("alpha", "history-alpha"));
  push(store, session, put("meal", "first", null, { name: "First" }));
  push(store, session, put("meal", "newer", 1, { name: "Current" }));
  const edit = { name: "Offline edit", oldUnsupportedField: true };
  expect(push(store, session, put("meal", "stale-draft", 1, edit)).results).toMatchObject([
    { status: "conflict", reason: "stale", current: { revision: 2, content: { name: "Current" } } },
  ]);
  expect(push(store, session, put("meal", "invalid-draft", 2, edit)).results).toMatchObject([
    { status: "rejected", code: "invalid-content" },
  ]);
});

const capturedMealNutrients = {
  kcal: 76.125,
  proteinG: 0,
  availableCarbohydratesG: null,
  fatG: 0.75,
  fiberG: 2,
};

function capturedMeal(id: string, name: string) {
  return {
    id,
    localDay: "2026-11-04",
    occurredAt: Date.UTC(2026, 10, 5, 0, 30, 0, 3),
    items: [
      {
        id: "captured-item",
        portion: { amount: 75, unit: "g" },
        food: {
          id: { provider: "bls", sourceId: "fixture-baked-oats" },
          name,
          release: "fixture-release",
          preparation: "cooked",
          nutrition: { basis: "per-100-g", nutrients: capturedMealNutrients },
        },
        nutrients: capturedMealNutrients,
      },
    ],
  };
}

function capturedMealForDay(id: string, localDay = "2026-11-04") {
  const meal = capturedMeal(id, `Meal ${id}`);
  return {
    ...meal,
    localDay,
    occurredAt: Date.parse(`${localDay}T00:30:00.003Z`) + 24 * 60 * 60 * 1000,
    utcOffsetMinutes: -240,
    items: meal.items.map((item) => ({ ...item, id: `${id}-item` })),
  };
}

test("pages only live meals for the captured day and keeps the exact account scope", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const account = "alpha";
  const alpha = sessionFor(store.createAccount(account, "shared-lineage"));
  const upper = sessionFor(store.createAccount("ALPHA", "shared-lineage"));
  const meals = Array.from({ length: 10 }, (_, index) => capturedMealForDay(`meal-${index}`));
  expect(
    push(store, alpha, ...meals.map((meal) => put(meal.id, meal.id, null, meal))).results,
  ).toHaveLength(10);
  expect(
    push(
      store,
      alpha,
      put("other-day", "other-day", null, capturedMealForDay("other-day", "2026-11-05")),
      remove("meal-1", "delete-meal-1", 2),
    ).results,
  ).toMatchObject([{ status: "accepted" }, { status: "accepted" }]);
  expect(
    push(store, upper, put("meal-0", "upper-meal-0", null, capturedMealForDay("meal-0"))).results,
  ).toMatchObject([{ status: "accepted" }]);
  const before = readFileSync(filename);

  const first = store.readMealDay(account, day);
  expect(first?.meals).toEqual(
    meals
      .slice(0, 9)
      .flatMap((meal, index) => (index === 1 ? [] : [{ ...meal, revision: index + 1 }])),
  );
  const next = first?.next;
  if (!next) throw new Error("Expected another page");
  expect(store.readMealDay(account, day, next)).toEqual({
    meals: [{ ...meals[9], revision: 10 }],
    next: null,
  });
  expect(store.readMealDay("ALPHA", day)?.meals).toHaveLength(1);
  expect(store.readMealDay("Alpha", day)).toBeNull();
  expect(() => store.readMealDay("ALPHA", day, next)).toThrow("Stale meal day cursor");
  expect(() => store.readMealDay(account, "2026-11-05", next)).toThrow("Stale meal day cursor");
  expect(() => store.readMealDay(account, "2026-11-31")).toThrow("Invalid captured meal day");
  expect(readFileSync(filename)).toEqual(before);
});

test("pages current meals across captured days with a range-specific account revision", () => {
  using store = openSyncStore(filename);
  const account = "alpha";
  const lineage = "shared-lineage";
  const alpha = sessionFor(store.createAccount(account, lineage));
  const upper = sessionFor(store.createAccount("ALPHA", lineage));
  const firstDay = "2026-11-04";
  const lastDay = "2026-11-07";
  const outside = Array.from({ length: 38 }, (_, index) => {
    const id = `outside-${index}`;
    return put(id, id, null, capturedMealForDay(id, "2026-11-03"));
  });
  expect(push(store, alpha, ...outside.slice(0, 33)).results).toHaveLength(33);

  const early = capturedMeal("first-day-meal", "Legacy oats");
  const first = {
    ...early,
    items: early.items.map((item) => ({ ...item, nutrients: { ...item.nutrients, kcal: 0 } })),
  };
  const last = capturedMealForDay("last-day-meal", lastDay);
  const moved = capturedMealForDay("moved", "2026-11-05");
  const removed = capturedMealForDay("removed", "2026-11-06");
  expect(
    push(
      store,
      alpha,
      ...[first, last, moved, removed].map((meal) => put(meal.id, meal.id, null, meal)),
    ).results,
  ).toMatchObject([
    { status: "accepted", revision: 34 },
    { status: "accepted", revision: 35 },
    { status: "accepted", revision: 36 },
    { status: "accepted", revision: 37 },
  ]);
  expect(
    push(
      store,
      alpha,
      put(moved.id, "move-away", 36, capturedMealForDay(moved.id, "2026-11-08")),
      remove(removed.id, "delete", 37),
    ).results,
  ).toMatchObject([
    { status: "accepted", revision: 38 },
    { status: "accepted", revision: 39 },
  ]);

  const other = capturedMeal(first.id, "Other account oats");
  expect(
    push(store, upper, ...outside, put(other.id, "upper", null, other)).results.at(-1),
  ).toEqual({ status: "accepted", revision: 39, submissionId: "upper" });
  const before = readFileSync(filename);
  const empty = store.readMealRange(account, firstDay, lastDay);
  if (!empty?.next) throw new Error("Expected a continuing empty meal range page");
  const { next } = empty;
  expect(empty).toEqual({
    meals: [],
    revision: 39,
    next: {
      accountBinding: account,
      lineage,
      revision: 39,
      afterRevision: 32,
      range: { firstDay, lastDay },
    },
  });
  expect(store.readMealRange(account, firstDay, lastDay, next)).toEqual({
    meals: [
      { ...first, revision: 34 },
      { ...last, revision: 35 },
    ],
    revision: 39,
    next: null,
  });
  const upperPage = store.readMealRange("ALPHA", firstDay, lastDay);
  expect(upperPage).toEqual({
    ...empty,
    next: { ...next, accountBinding: "ALPHA" },
  });
  if (!upperPage?.next) throw new Error("Expected the matching cursor for the other account");
  expect(store.readMealRange("ALPHA", firstDay, lastDay, upperPage.next)).toEqual({
    meals: [{ ...other, revision: 39 }],
    revision: 39,
    next: null,
  });
  expect(store.readMealRange("Alpha", firstDay, lastDay)).toBeNull();
  expect(() => store.readMealRange("ALPHA", firstDay, lastDay, next)).toThrow(
    /^Stale meal range cursor$/,
  );
  expect(() => store.readMealRange(account, firstDay, "2026-11-08", next)).toThrow(
    /^Stale meal range cursor$/,
  );
  expect(() => store.readMealRange(account, lastDay, firstDay)).toThrow(
    /^Invalid captured meal range$/,
  );
  expect(() => store.readMealRange(account, firstDay, "2026-11-31")).toThrow(
    /^Invalid captured meal range$/,
  );
  const weightCursor = store.readWeighInRange(account, firstDay, lastDay)?.next;
  if (!weightCursor) throw new Error("Expected a weigh-in continuation for the same revisions");
  expect(() =>
    store.readMealRange(
      account,
      firstDay,
      lastDay,
      weightCursor as unknown as NonNullable<Parameters<SyncStore["readMealRange"]>[3]>,
    ),
  ).toThrow(/^Stale meal range cursor$/);
  expect(readFileSync(filename)).toEqual(before);

  expect(
    push(store, alpha, put("newer", "newer", null, capturedMealForDay("newer", lastDay))).results,
  ).toMatchObject([{ status: "accepted", revision: 40 }]);
  expect(() => store.readMealRange(account, firstDay, lastDay, next)).toThrow(
    /^Stale meal range cursor$/,
  );
  const newCursor = store.readMealRange(account, firstDay, lastDay)?.next;
  if (!newCursor) throw new Error("Expected a continuation at the new revision");
  using fixture = new DatabaseSync(filename);
  fixture
    .prepare("UPDATE sync_accounts SET lineage = ? WHERE account_binding = ?")
    .run("restored", account);
  expect(() => store.readMealRange(account, firstDay, lastDay, newCursor)).toThrow(
    /^Stale meal range cursor$/,
  );
});

test("totals captured meal pages at one exact account revision", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  const upper = sessionFor(store.createAccount("ALPHA", "lineage-upper"));
  const meals = Array.from({ length: 11 }, (_, index) => capturedMealForDay(`total-${index}`));

  expect(
    push(store, alpha, ...meals.map((meal) => put(meal.id, meal.id, null, meal))).results,
  ).toHaveLength(11);
  expect(
    push(
      store,
      alpha,
      remove("total-1", "deleted-total", 2),
      put("total-3", "moved-total", 4, capturedMealForDay("total-3", "2026-11-05")),
    ).results,
  ).toMatchObject([{ status: "accepted" }, { status: "accepted" }]);
  expect(
    push(store, upper, put("total-0", "upper-total", null, capturedMealForDay("total-0"))).results,
  ).toMatchObject([{ status: "accepted" }]);
  const before = readFileSync(filename);

  const first = store.readMealDayTotalsPage("alpha", day);
  if (!first?.next) throw new Error("Expected another page");
  const cursor = first.next;
  expect(first).toMatchObject({
    revision: 13,
    mealCount: 8,
    itemCount: 8,
    pageTotals: {
      kcal: 609,
      proteinG: 0,
      availableCarbohydratesG: null,
      fatG: 6,
      fiberG: 16,
    },
  });
  expect(store.readMealDayTotalsPage("alpha", day, cursor)).toEqual({
    revision: 13,
    mealCount: 1,
    itemCount: 1,
    pageTotals: capturedMealNutrients,
    next: null,
  });
  expect(store.readMealDayTotalsPage("ALPHA", day)).toEqual({
    revision: 1,
    mealCount: 1,
    itemCount: 1,
    pageTotals: capturedMealNutrients,
    next: null,
  });
  expect(() => store.readMealDayTotalsPage("ALPHA", day, cursor)).toThrow("Stale meal day cursor");
  expect(store.readMealDayTotalsPage("alpha", "2026-11-06")).toEqual({
    revision: 13,
    mealCount: 0,
    itemCount: 0,
    pageTotals: { kcal: 0, proteinG: 0, availableCarbohydratesG: 0, fatG: 0, fiberG: 0 },
    next: null,
  });
  expect(store.readMealDayTotalsPage("Alpha", day)).toBeNull();
  expect(() => store.readMealDayTotalsPage("alpha", "2026-11-31")).toThrow(
    "Invalid captured meal day",
  );
  expect(readFileSync(filename)).toEqual(before);
  expect(push(store, alpha, remove("total-0", "deleted-after-page", 1)).results).toMatchObject([
    { status: "accepted" },
  ]);
  expect(() => store.readMealDayTotalsPage("alpha", day, cursor)).toThrow("Stale meal day cursor");
});

test("daily subtotal pages can reach a captured day beyond a long account history", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  for (let batch = 0; batch < 16; batch += 1) {
    const many = Array.from({ length: 64 }, (_, index): Submission => {
      const id = `weight-${batch}-${index}`;
      return {
        kind: "weigh-in",
        op: "put",
        id,
        submissionId: id,
        baseRevision: null,
        content: { id, localDay: "2026-11-03", occurredAt: 1, kg: 78.5 },
      };
    });
    expect(push(store, alpha, ...many).results.every(({ status }) => status === "accepted")).toBe(
      true,
    );
  }
  const included = capturedMealForDay("known-meal");
  expect(push(store, alpha, put(included.id, "known-put", null, included)).results).toMatchObject([
    { status: "accepted" },
  ]);

  let page = store.readMealDayTotalsPage("alpha", day);
  for (let pageIndex = 0; pageIndex < 32; pageIndex += 1) {
    if (!page?.next) throw new Error("Expected a continuation for the account history");
    expect(page.itemCount).toBe(0);
    expect(page.next.afterRevision).toBe(32 * (pageIndex + 1));
    page = store.readMealDayTotalsPage("alpha", day, page.next);
  }
  expect(page).toEqual({
    revision: 1025,
    mealCount: 1,
    itemCount: 1,
    pageTotals: capturedMealNutrients,
    next: null,
  });
});

test("meal subtotal and range pages count bytes of other captured days before reading them", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  const included = capturedMealForDay("visible-meal");
  expect(push(store, alpha, put(included.id, "visible-put", null, included)).results).toMatchObject(
    [{ status: "accepted" }],
  );

  const opaque = "x".repeat(950_000);
  for (let index = 0; index < 9; index += 1) {
    const id = `large-other-day-${index}`;
    const meal = { ...capturedMealForDay(id, "2026-11-05"), opaque };
    expect(push(store, alpha, put(id, id, null, meal)).results).toMatchObject([
      { status: "accepted" },
    ]);
  }

  expect(store.readMealDay("alpha", day)?.meals).toHaveLength(1);
  const first = store.readMealDayTotalsPage("alpha", day);
  if (!first?.next) throw new Error("Expected a continuation at the byte limit");
  expect(first.next.afterRevision).toBe(9);
  expect(first.pageTotals).toEqual(capturedMealNutrients);
  expect(store.readMealDayTotalsPage("alpha", day, first.next)).toMatchObject({
    revision: 10,
    mealCount: 0,
    itemCount: 0,
    next: null,
  });
  const range = store.readMealRange("alpha", "2026-11-03", day);
  if (!range?.next) throw new Error("Expected the meal range to use the same byte budget");
  expect(range.next.afterRevision).toBe(9);
  expect(range.meals).toEqual([{ ...included, revision: 1 }]);
  expect(store.readMealRange("alpha", "2026-11-03", day, range.next)).toEqual({
    meals: [],
    revision: 10,
    next: null,
  });
});

test("daily subtotal pages charge both copies of stored tombstone IDs", () => {
  using store = openSyncStore(filename, { applyContent: applyRecordContent });
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  for (let index = 0; index < 7; index += 1) {
    const id = `tombstone-${index}`.padEnd(640 * 1024, "x");
    expect(push(store, alpha, remove(id, `deleted-${index}`, null)).results).toMatchObject([
      { status: "accepted" },
    ]);
  }

  const first = store.readMealDayTotalsPage("alpha", day);
  if (!first?.next) throw new Error("Expected a continuation at the tombstone byte limit");
  expect(first.next.afterRevision).toBe(6);
  expect(first.itemCount).toBe(0);
  expect(store.readMealDayTotalsPage("alpha", day, first.next)).toMatchObject({
    revision: 7,
    itemCount: 0,
    next: null,
  });
});

test("daily subtotal pages distinguish arithmetic overflow from invalid snapshots", () => {
  using store = openSyncStore(filename, { applyContent: applyRecordContent });
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  for (const id of ["large-amount-a", "large-amount-b"]) {
    const captured = capturedMealForDay(id);
    const item = captured.items[0];
    if (!item) throw new Error("Expected a captured item");
    const content = {
      ...captured,
      items: [{ ...item, nutrients: { ...item.nutrients, kcal: 1e308 } }],
    };
    expect(push(store, alpha, put(id, id, null, content)).results).toMatchObject([
      { status: "accepted" },
    ]);
  }
  expect(store.readMealDayTotalsPage("alpha", day)).toEqual({
    revision: 2,
    mealCount: 2,
    itemCount: 2,
    pageTotals: null,
    next: null,
  });
});

test.each(["revision", "identity"] as const)(
  "rejects a duplicate %s without reading uncharged stored bytes",
  (collision) => {
    using store = openSyncStore(filename);
    store.createAccount("alpha", "lineage-alpha");
    using fixture = new DatabaseSync(filename, { enableForeignKeyConstraints: false });
    fixture.exec(`
      UPDATE main.sync_accounts SET revision = 6 WHERE account_binding = 'alpha';
      ALTER TABLE main.sync_records RENAME TO original_records;
      CREATE TABLE main.sync_records (
        account_binding TEXT, revision INTEGER, kind TEXT, record_id TEXT, content TEXT
      ) STRICT;
    `);
    const insert = fixture.prepare(
      "INSERT INTO main.sync_records VALUES ('alpha', ?, 'meal', ?, ?)",
    );
    for (let revision = 1; revision <= 4; revision += 1) {
      insert.run(revision, String(revision).padEnd(maxSyncEnvelopeBytes - 1, "x"), null);
    }
    insert.run(5, "s", null);
    if (collision === "revision") {
      insert.run(5, "y".repeat(maxSyncEnvelopeBytes - 1), null);
    } else {
      insert.run(6, "s", JSON.stringify({ extra: "x".repeat(maxSyncEnvelopeBytes - 32) }));
    }

    type Statement = ReturnType<DatabaseSync["prepare"]>;
    const prototype: Statement = Object.getPrototypeOf(insert);
    const originalAll = prototype.all;
    const originalGet = prototype.get;
    let storedBytes = 0;
    function charge(row: Record<string, unknown> | undefined) {
      for (const column of ["matching_id", "record_id", "content"]) {
        const value = row?.[column];
        if (typeof value === "string") storedBytes += Buffer.byteLength(value);
        if (value instanceof Uint8Array) storedBytes += value.byteLength;
      }
    }
    using _allRows = vi.spyOn(prototype, "all").mockImplementation(function (
      this: Statement,
      ...args: Parameters<Statement["all"]>
    ) {
      const rows = Reflect.apply(originalAll, this, args) as ReturnType<Statement["all"]>;
      for (const row of rows) charge(row);
      return rows;
    });
    using _singleRow = vi.spyOn(prototype, "get").mockImplementation(function (
      this: Statement,
      ...args: Parameters<Statement["get"]>
    ) {
      const row = Reflect.apply(originalGet, this, args) as ReturnType<Statement["get"]>;
      charge(row);
      return row;
    });

    expect(() => store.readMealDayTotalsPage("alpha", "2026-11-04")).toThrow(
      /^Invalid stored meal day$/,
    );
    expect(storedBytes).toBeGreaterThanOrEqual(8 * (maxSyncEnvelopeBytes - 1));
    expect(storedBytes).toBeLessThanOrEqual(8 * maxSyncEnvelopeBytes);
  },
);

test("continues after an empty bounded scan and invalidates continuation after an account edit", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  const beta = sessionFor(store.createAccount("beta", "lineage-beta"));
  const staleDay = Array.from({ length: 33 }, (_, index) => {
    const id = `earlier-${index}`;
    return put(id, id, null, capturedMealForDay(id, "2026-11-03"));
  });
  const included = capturedMealForDay("included");
  expect(
    push(store, alpha, ...staleDay, put(included.id, "included", null, included)).results,
  ).toHaveLength(34);

  const first = store.readMealDay("alpha", day);
  expect(first?.meals).toEqual([]);
  const next = first?.next;
  if (!next) throw new Error("Expected an empty page with a continuation");
  const betaMeal = capturedMealForDay("beta-only");
  expect(
    push(store, beta, put(betaMeal.id, "other-account", null, betaMeal)).results,
  ).toMatchObject([{ status: "accepted" }]);
  expect(store.readMealDay("alpha", day, next)).toEqual({
    meals: [{ ...included, revision: 34 }],
    next: null,
  });
  expect(push(store, alpha, remove("earlier-0", "delete-earlier", 1)).results).toMatchObject([
    { status: "accepted" },
  ]);
  expect(() => store.readMealDay("alpha", day, next)).toThrow("Stale meal day cursor");
  expect(store.readMealDay("alpha", day)?.next?.revision).toBe(35);
});

test("fails closed for malformed meal identity without reading another account", () => {
  using store = openSyncStore(filename);
  const meal = capturedMealForDay("valid-meal");
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  const beta = sessionFor(store.createAccount("beta", "lineage-beta"));
  expect(push(store, alpha, put(meal.id, "alpha-meal", null, meal)).results).toMatchObject([
    { status: "accepted" },
  ]);
  expect(push(store, beta, put(meal.id, "beta-meal", null, meal)).results).toMatchObject([
    { status: "accepted" },
  ]);
  using db = new DatabaseSync(filename);
  db.prepare(
    "UPDATE sync_records SET record_id = CAST(X'FF' AS TEXT) WHERE account_binding = ?",
  ).run("alpha");

  expect(() => store.readMealDay("alpha", meal.localDay)).toThrow("Invalid stored meal day");
  expect(store.readMealDay("beta", meal.localDay)).toEqual({
    meals: [{ ...meal, revision: 1 }],
    next: null,
  });
});

test("rejects changed, malformed or oversized persisted lineage on a continued meal-day read", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const alpha = sessionFor(store.createAccount("alpha", "lineage-\uFFFD"));
  const submissions = Array.from({ length: 9 }, (_, index) => {
    const id = `meal-${index}`;
    return put(id, id, null, capturedMealForDay(id));
  });
  expect(push(store, alpha, ...submissions).results).toHaveLength(9);
  const next = store.readMealDay("alpha", day)?.next;
  if (!next) throw new Error("Expected another page");
  expect(store.readMealDay("alpha", day, next)?.meals).toHaveLength(1);

  using db = new DatabaseSync(filename);
  const setLineage = db.prepare(
    "UPDATE main.sync_accounts SET lineage = CAST(? AS TEXT) WHERE account_binding = 'alpha'",
  );
  setLineage.run("restored-lineage");
  expect(() => store.readMealDay("alpha", day, next)).toThrow(/^Stale meal day cursor$/);
  setLineage.run(Buffer.from("6c696e656167652dff", "hex"));
  expect(() => store.readMealDay("alpha", day, next)).toThrow(/^Invalid stored meal day$/);
  setLineage.run("界".repeat(maxSyncEnvelopeBytes / 4));
  expect(() => store.readMealDay("alpha", day)).toThrow(/^Invalid stored meal day$/);
});

test("excludes all coerced account rows before advancing the meal-day cursor", () => {
  using store = openSyncStore(filename);
  const day = "2026-11-04";
  const first = store.createAccount("1", "first-lineage");
  const second = store.createAccount("01", "second-lineage");
  using fixture = new DatabaseSync(filename);
  fixture.prepare("UPDATE sync_accounts SET revision = 34").run();
  const write = fixture.prepare(
    "INSERT INTO sync_records (account_binding, revision, kind, record_id) VALUES (?, ?, 'weigh-in', ?)",
  );
  for (let revision = 1; revision <= 33; revision++) {
    write.run(first.accountBinding, revision, `first-${revision}`);
  }
  write.run(second.accountBinding, 34, "second");
  expect(store.readMealDay(second.accountBinding, day)).toEqual({ meals: [], next: null });
  fixture.exec(`
    ALTER TABLE main.sync_records RENAME TO original_records;
    CREATE TABLE main.sync_records (
      account_binding INTEGER, revision INTEGER, kind TEXT, record_id TEXT, content TEXT
    ) STRICT;
    INSERT INTO main.sync_records
      SELECT CAST(account_binding AS INTEGER), revision, kind, record_id, content FROM main.original_records;
  `);
  expect(store.readMealDay(second.accountBinding, day)).toEqual({ meals: [], next: null });
});

test("does not decode a malformed BLOB ID as another current meal", () => {
  using store = openSyncStore(filename);
  const alpha = sessionFor(store.createAccount("alpha", "lineage-alpha"));
  const meal = capturedMealForDay("meal-1");
  const latest = { ...meal, utcOffsetMinutes: -300 };
  expect(push(store, alpha, put(meal.id, "create", null, meal)).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  expect(push(store, alpha, put(meal.id, "edit", 1, latest)).results).toMatchObject([
    { status: "accepted", revision: 2 },
  ]);
  using fixture = new DatabaseSync(filename);
  fixture.exec(`
    ALTER TABLE main.sync_records RENAME TO original_records;
    CREATE TABLE main.sync_records (
      account_binding TEXT, revision INTEGER, kind TEXT, record_id ANY, content TEXT
    ) STRICT;
    INSERT INTO main.sync_records SELECT * FROM main.original_records;
    INSERT INTO main.sync_records VALUES ('alpha', 1, 'meal', X'6D65616C2D31', NULL);
  `);
  expect(store.readMeal("alpha", meal.id)).toEqual({ ...latest, revision: 2 });
  expect(() => store.readMealDay("alpha", meal.localDay)).toThrow(/^Invalid stored meal day$/);
});

test("reads only a current live meal in the exact account and preserves captured fields", () => {
  const id = "same-meal";
  const alphaMeal = { ...capturedMeal(id, "Alpha baked oats"), utcOffsetMinutes: -240 };
  const upperMeal = capturedMeal(id, "Uppercase account baked oats");
  {
    using store = openSyncStore(filename);
    const alpha = sessionFor(store.createAccount("alpha", "alpha-lineage"));
    const upper = sessionFor(store.createAccount("ALPHA", "uppercase-lineage"));
    const opaque = {
      ...alphaMeal,
      revision: 9999,
      internal: "server-only metadata",
      items: alphaMeal.items.map((item) => ({ ...item, internal: "nested metadata" })),
    };
    expect(push(store, alpha, put(id, "alpha-meal", null, opaque)).results).toMatchObject([
      { status: "accepted", revision: 1 },
    ]);
    expect(push(store, upper, put(id, "upper-meal", null, upperMeal)).results).toMatchObject([
      { status: "accepted", revision: 1 },
    ]);
    const original = readFileSync(filename);
    expect(store.readMeal("alpha", id)).toEqual({ ...alphaMeal, revision: 1 });
    expect(store.readMeal("ALPHA", id)).toEqual({ ...upperMeal, revision: 1 });
    expect(store.readMeal("Alpha", id)).toBeNull();
    expect(store.readMeal("alpha", "SAME-MEAL")).toBeNull();
    expect(store.readMeal("alpha", "missing")).toBeNull();
    expect(store.readMeal("alpha", "bad\0id")).toBeNull();
    expect(store.readWeighIn("alpha", id)).toBeNull();
    expect(readFileSync(filename)).toEqual(original);
    expect(pull(store, alpha).changes[0]).toMatchObject({ content: opaque });
    expect(
      push(store, sessionFor(store.history("alpha")), remove(id, "remove-meal", 1)).results,
    ).toMatchObject([{ status: "accepted", revision: 2 }]);
  }
  using reopened = openSyncStore(filename);
  expect(reopened.readMeal("alpha", id)).toBeNull();
  expect(reopened.readMeal("ALPHA", id)).toEqual({ ...upperMeal, revision: 1 });
});

test("rejects a persisted meal deletion beyond its account revision", () => {
  using store = openSyncStore(filename);
  const alpha = sessionFor(store.createAccount("alpha", "alpha-lineage"));
  const id = "deleted-meal";
  expect(
    push(store, alpha, put(id, "create-meal", null, capturedMeal(id, "Oats"))).results,
  ).toMatchObject([{ status: "accepted", revision: 1 }]);
  expect(
    push(store, sessionFor(store.history("alpha")), remove(id, "remove-meal", 1)).results,
  ).toMatchObject([{ status: "accepted", revision: 2 }]);
  expect(store.readMeal("alpha", id)).toBeNull();
  using db = new DatabaseSync(filename);
  db.prepare("UPDATE main.sync_records SET revision = ? WHERE record_id = ?").run(3, id);
  expect(() => store.readMeal("alpha", id)).toThrowError(/^Invalid stored meal$/);
});

test("does not read persisted current meals for an invalid wire account binding", () => {
  using store = openSyncStore(filename);
  const account = "a".repeat(1025);
  expect(() => store.createAccount(account, "lineage")).toThrow();
  using db = new DatabaseSync(filename);
  db.prepare("INSERT INTO main.sync_accounts(account_binding,lineage,revision) VALUES (?,?,?)").run(
    account,
    "lineage",
    1,
  );
  const id = "overlong-account-meal";
  db.prepare(
    "INSERT INTO main.sync_records(account_binding,revision,kind,record_id,content) VALUES (?,?,?,?,?)",
  ).run(account, 1, "meal", id, JSON.stringify(capturedMeal(id, "Oats")));
  expect(store.readMeal(account, id)).toBeNull();
});

test.each([
  [
    "invalid calendar day",
    (meal: ReturnType<typeof capturedMeal>) => ({ ...meal, localDay: "2026-02-30" }),
  ],
  ["mismatched ID", (meal: ReturnType<typeof capturedMeal>) => ({ ...meal, id: "another-meal" })],
  [
    "oversized artifact",
    (meal: ReturnType<typeof capturedMeal>) => ({
      ...meal,
      internal: "x".repeat(maxSyncEnvelopeBytes),
    }),
  ],
])("rejects a stored meal with %s without reading its opaque fields", (_label, malformed) => {
  using store = openSyncStore(filename);
  const alpha = sessionFor(store.createAccount("alpha", "alpha-lineage"));
  const id = "stored-corrupt-meal";
  const meal = capturedMeal(id, "Original baked oats");
  expect(push(store, alpha, put(id, "create-meal", null, meal)).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  using db = new DatabaseSync(filename);
  db.prepare(
    "UPDATE main.sync_records SET content = ? WHERE account_binding = ? AND record_id = ?",
  ).run(JSON.stringify(malformed(meal)), "alpha", id);
  const before = readFileSync(filename);
  expect(() => store.readMeal("alpha", id)).toThrow("Invalid stored meal");
  expect(store.readMeal("another-account", id)).toBeNull();
  expect(readFileSync(filename)).toEqual(before);
});

test("reads a supported UTF-16 store even when the captured text uses more physical bytes", () => {
  writeFileSync(filename, "", { mode: 0o600, flag: "wx" });
  {
    using db = new DatabaseSync(filename);
    db.exec("PRAGMA encoding = 'UTF-16be'; CREATE TABLE marker (value); DROP TABLE marker;");
  }
  using store = openSyncStore(filename);
  const alpha = sessionFor(store.createAccount("alpha", "alpha-lineage"));
  const id = "historical-encoding";
  const meal = capturedMeal(id, "Baked oats 🍎");
  const opaque = {
    ...meal,
    internal: "x".repeat(Math.floor((maxSyncEnvelopeBytes * 3) / 4)),
  };
  expect(push(store, alpha, put(id, "utf16-meal", null, opaque)).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  expect(store.readMeal("alpha", id)).toEqual({ ...meal, revision: 1 });
  const weighing = {
    id: "captured-ä-⚖️",
    localDay: "2026-11-04",
    occurredAt: 100,
    kg: 72.123,
  };
  expect(
    push(store, alpha, {
      kind: "weigh-in",
      op: "put",
      id: weighing.id,
      submissionId: "utf16-reading",
      baseRevision: null,
      content: { ...weighing, internal: opaque.internal },
    }).results,
  ).toMatchObject([{ status: "accepted", revision: 2 }]);
  const before = readFileSync(filename);
  expect(store.readWeighInRange("alpha", weighing.localDay, weighing.localDay)).toEqual({
    weighIns: [{ ...weighing, revision: 2 }],
    revision: 2,
    next: null,
  });
  expect(readFileSync(filename).equals(before)).toBe(true);
});

test("refuses a current record when an incompatible store coerces its account binding", () => {
  using store = openSyncStore(filename);
  const first = sessionFor(store.createAccount("1", "first-lineage"));
  store.createAccount("01", "second-lineage");
  const id = "scoped-meal";
  const meal = capturedMeal(id, "First account meal");
  expect(push(store, first, put(id, "first-meal", null, meal)).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
  expect(store.readMeal("01", id)).toBeNull();

  using fixture = new DatabaseSync(filename);
  fixture.exec(`
    ALTER TABLE main.sync_records RENAME TO original_records;
    CREATE TABLE main.sync_records (
      account_binding INTEGER, revision INTEGER, kind TEXT, record_id TEXT, content TEXT
    ) STRICT;
    INSERT INTO main.sync_records
      SELECT CAST(account_binding AS INTEGER), revision, kind, record_id, content FROM main.original_records;
  `);
  const before = readFileSync(filename);
  expect(() => store.readMeal("01", id)).toThrowError(/^Invalid stored meal$/);
  expect(readFileSync(filename)).toEqual(before);
});

test("keeps SQLite query diagnostics out of meal and weigh-in results", () => {
  using store = openSyncStore(filename);
  store.createAccount("alpha", "alpha-lineage");
  using fixture = new DatabaseSync(filename);
  fixture.exec(`
    ALTER TABLE main.sync_records RENAME TO original_records;
    CREATE VIEW main.sync_records AS SELECT * FROM main.synthetic_missing_object;
  `);
  expect(() => store.readMeal("alpha", "fixture-meal")).toThrowError(/^Invalid stored meal$/);
  expect(() => store.readWeighIn("alpha", "fixture-weight")).toThrowError(
    /^Invalid stored weigh-in$/,
  );
  expect(() => store.readMealDay("alpha", "2026-11-04")).toThrowError(/^Invalid stored meal day$/);
});

test.each(["UTF-16le", "UTF-16be"])(
  "enforces the same decoded byte limit in a %s store",
  (encoding) => {
    writeFileSync(filename, "", { mode: 0o600, flag: "wx" });
    {
      using db = new DatabaseSync(filename);
      db.exec(`PRAGMA encoding = '${encoding}'; CREATE TABLE marker (value); DROP TABLE marker;`);
    }
    using store = openSyncStore(filename);
    const alpha = sessionFor(store.createAccount("alpha", "alpha-history"));
    const id = "oversized-decoded";
    const meal = capturedMeal(id, "Baked oats");
    expect(push(store, alpha, put(id, "normal-size", null, meal)).results).toMatchObject([
      { status: "accepted", revision: 1 },
    ]);
    expect(store.readMeal("alpha", id)).toEqual({ ...meal, revision: 1 });

    const oversized = JSON.stringify({
      ...meal,
      synthetic: "界".repeat(Math.ceil(maxSyncEnvelopeBytes / 3)),
    });
    expect(Buffer.byteLength(oversized, "utf8")).toBeGreaterThan(maxSyncEnvelopeBytes);
    expect(Buffer.byteLength(oversized, "utf16le")).toBeLessThan(maxSyncEnvelopeBytes);
    using fixture = new DatabaseSync(filename);
    fixture
      .prepare("UPDATE main.sync_records SET content = ? WHERE record_id = ?")
      .run(oversized, id);
    const before = readFileSync(filename);
    expect(() => store.readMeal("alpha", id)).toThrowError(/^Invalid stored meal$/);
    expect(readFileSync(filename)).toEqual(before);
  },
);
