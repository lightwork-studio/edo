import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDiaryItem } from "@edo/core";
import { openDiary, readFavoriteSnapshot, type SqliteConnection } from "@edo/storage";
import { expect, it } from "vitest";
import {
  readSyncBlocker,
  reviewItemPage,
  reviewQuantityFormatter,
  syncBlockerNotice,
} from "../src/sync-blockers";

it("bounds each captured meal page and reaches a partial final page without repeating items", () => {
  const items = Array.from({ length: 61 }, (_, index) => ({ id: `item-${index + 1}` }));
  const pages = [0, 1, 2, 3].map((page) => reviewItemPage(items, page));
  expect(pages.map(({ start, end }) => [start, end])).toEqual([
    [0, 20],
    [20, 40],
    [40, 60],
    [60, 61],
  ]);
  expect(pages.map(({ items }) => items.length)).toEqual([20, 20, 20, 1]);
  expect(pages.flatMap(({ items }) => items)).toEqual(items);
  expect(reviewItemPage([], 0)).toEqual({ items: [], total: 0, start: 0, end: 0 });
});

it("keeps weight precision when the locale uses a different decimal separator or numeral glyph", () => {
  const german = reviewQuantityFormatter("de-DE");
  expect(german(80.0021)).toBe("80,0021");
  expect(german(80.0022)).toBe("80,0022");
  expect(reviewQuantityFormatter("de-CH")(80.0021)).toBe("80.0021");
  expect(reviewQuantityFormatter("en-US-u-nu-mathbold")(80.0021)).toBe("80.0021");
});

function connectionFor(db: DatabaseSync): SqliteConnection {
  return {
    exec: (sql) => db.exec(sql),
    run: (sql, ...parameters) => void db.prepare(sql).run(...parameters),
    get: (sql, ...parameters) => db.prepare(sql).get(...parameters),
    all: (sql, ...parameters) => db.prepare(sql).all(...parameters),
  };
}

function open(db: DatabaseSync) {
  return openDiary({
    connection: connectionFor(db),
    async backupBeforeMigration() {
      throw new Error("The test diary is blank or current");
    },
  });
}

it("finds persisted record blockers offline and exposes only their presentation fields", async () => {
  const temp = mkdtempSync(join(tmpdir(), "edo-mobile-sync-blockers-"));
  const path = join(temp, "diary.sqlite");
  const meal = { kind: "meal", id: "fixture-meal" };
  const weight = { kind: "weigh-in", id: "fixture-weight" };
  const privateText = { name: "Private test content" };
  try {
    {
      using db = new DatabaseSync(path);
      const diary = await open(db);
      expect(syncBlockerNotice(diary.sync.journal)).toBe("clear");
      db.exec(`INSERT INTO edo_sync_binding
        VALUES (1, 'https://example.test', 'account', 'lineage', 2, 1)`);
      const insert = db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)");
      for (const key of [meal, weight]) {
        const submissionId = `old-${key.id}`;
        const isMeal = key === meal;
        const record = {
          key,
          baseRevision: null,
          base: null,
          pending: isMeal ? { op: "delete", submissionId: "new-meal-edit" } : null,
          attempt: null,
          blocked: {
            submission: {
              ...key,
              baseRevision: null,
              submissionId,
              op: "put",
              content: privateText,
            },
            result: isMeal
              ? {
                  submissionId,
                  status: "conflict",
                  reason: "exists",
                  current: { ...key, state: "live", revision: 1, content: privateText },
                }
              : {
                  submissionId,
                  status: "rejected",
                  code: "invalid-content",
                  message: "Account response detail",
                },
          },
        };
        insert.run(key.kind, key.id, JSON.stringify(record));
      }
    }

    using reopened = new DatabaseSync(path);
    const diary = await open(reopened);
    const { journal } = diary.sync;
    const rawBefore = reopened
      .prepare("SELECT content FROM edo_sync_outbox ORDER BY kind, id")
      .all();
    expect(syncBlockerNotice(journal)).toBe("blocked");
    const first = readSyncBlocker(journal, null);
    expect(first).toEqual({
      state: "blocked",
      kind: "meal",
      reason: "exists",
      operation: "delete",
      next: meal,
      meal: {
        phone: { state: "deleted" },
        account: { state: "unavailable" },
      },
    });
    if (first.state !== "blocked") throw new Error("Expected the first blocker");
    expect(readSyncBlocker(journal, first.next)).toEqual({
      state: "blocked",
      kind: "weigh-in",
      reason: "invalid-content",
      operation: "put",
      next: null,
      weighIn: { phone: { state: "unavailable" }, account: { state: "unknown" } },
    });
    expect(reopened.prepare("SELECT content FROM edo_sync_outbox ORDER BY kind, id").all()).toEqual(
      rawBefore,
    );
    expect(readSyncBlocker({ ...journal, blockedReview: () => null }, null)).toEqual({
      state: "changed",
      next: meal,
    });
    reopened.exec(`UPDATE edo_sync_outbox SET
      content = json_set(content, '$.blocked.submission.op', 'invalid') WHERE kind = 'meal'`);
    const unreadable = readSyncBlocker(journal, null);
    expect(unreadable).toEqual({ state: "error", next: meal });
    expect(readSyncBlocker(journal, unreadable.next)).toMatchObject({
      state: "blocked",
      kind: "weigh-in",
    });
    reopened.exec(`UPDATE edo_sync_outbox SET content =
      json_set(content, '$.blocked.submission.op', 'put', '$.blocked.result.status', 'damaged')
      WHERE kind = 'meal'`);
    expect(() => journal.blockedRecords(null, 1)).toThrow(/Invalid blocked sync record/);
    expect(syncBlockerNotice(journal)).toBe("blocked");
    const malformedStatus = readSyncBlocker(journal, null);
    expect(malformedStatus).toEqual({ state: "error", next: meal });
    expect(readSyncBlocker(journal, malformedStatus.next)).toMatchObject({
      state: "blocked",
      kind: "weigh-in",
    });

    // An invalid receipt can also defeat an adapter's integer conversion before validation.
    reopened.exec(`UPDATE edo_sync_outbox SET content =
      json_set(content, '$.blocked.result.status', 9007199254740992) WHERE kind = 'meal'`);
    expect(readSyncBlocker(journal, null)).toEqual({ state: "error", next: meal });
    expect(readSyncBlocker(journal, meal)).toMatchObject({ state: "blocked", kind: "weigh-in" });

    // The marker itself can be damaged while the row still passes the JSON constraint.
    reopened.exec(`UPDATE edo_sync_outbox SET content =
      json_set(content, '$.blocked', 'damaged') WHERE kind = 'meal'`);
    expect(journal.blockedRecords(null, 1).records.map(({ key }) => key)).toEqual([weight]);
    expect(syncBlockerNotice(journal)).toBe("blocked");
    expect(readSyncBlocker(journal, null)).toEqual({ state: "error", next: meal });
    expect(readSyncBlocker(journal, meal)).toMatchObject({ state: "blocked", kind: "weigh-in" });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it("shows the latest phone change and account weigh-in without opaque or identity fields", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const key = { kind: "weigh-in", id: "reviewed-weight" };
  const captured = {
    id: key.id,
    kg: 80.002,
    localDay: "2026-11-10",
    occurredAt: Date.parse("2026-11-11T00:30:00.003Z"),
  };
  const { id: _id, ...visible } = captured;
  const submitted = { ...captured, kg: 79 };
  const received = { ...key, state: "live", revision: 2, content: { ...captured, kg: 81 } };
  const pulled = {
    ...received,
    revision: 3,
    content: { ...captured, kg: 81.003, future: "opaque fixture field" },
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'account', 'lineage', 3, 3)`);
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify({
      key,
      baseRevision: 1,
      base: null,
      pending: { op: "put", submissionId: "latest", content: { ...captured, private: "fixture" } },
      attempt: null,
      blocked: {
        submission: {
          ...key,
          baseRevision: 1,
          submissionId: "prior",
          op: "put",
          content: submitted,
        },
        result: { submissionId: "prior", status: "conflict", reason: "stale", current: received },
      },
    }),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    pulled.revision,
    JSON.stringify(pulled),
  );
  const review = readSyncBlocker(journal, null);
  if (review.state !== "blocked") throw new Error("Expected a tracked weigh-in conflict");
  expect(review.weighIn).toEqual({
    phone: { state: "live", ...visible },
    account: { state: "live", ...visible, kg: 81.003 },
  });

  const setAccount = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  setAccount.run(2, JSON.stringify({ ...received, content: { ...captured, kg: 83 } }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { account: { state: "unavailable" } },
  });
  const setReceipt = db.prepare(
    "UPDATE edo_sync_outbox SET content = json_set(content, '$.blocked.result.current', json(?))",
  );
  setReceipt.run(JSON.stringify({ ...key, revision: 2, state: "unavailable" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { account: { state: "live", ...visible, kg: 83 } },
  });
  setAccount.run(2, JSON.stringify({ ...key, revision: 2, state: "deleted" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { account: { state: "unavailable" } },
  });
  setReceipt.run(JSON.stringify({ ...received, content: { ...captured, kg: 82 } }));
  setAccount.run(2, JSON.stringify({ ...key, revision: 2, state: "unavailable" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { account: { state: "live", ...visible, kg: 82 } },
  });
  setReceipt.run(JSON.stringify({ ...key, revision: 2, state: "deleted" }));
  setAccount.run(3, JSON.stringify({ ...received, revision: 3 }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { account: { state: "unavailable" } },
  });
  setAccount.run(4, JSON.stringify({ ...key, revision: 4, state: "deleted" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { account: { state: "deleted" } },
  });
  db.exec(`UPDATE edo_sync_outbox SET content =
    json_set(content, '$.pending.content.localDay', '2026-02-29')`);
  expect(readSyncBlocker(journal, null)).toMatchObject({
    weighIn: { phone: { state: "unavailable" } },
  });
});

it("compares captured meals without exposing opaque fields or changing the saved journal", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const key = { kind: "meal", id: "reviewed-meal" };
  const day = { localDay: "2026-11-05", occurredAt: 1793910600003, utcOffsetMinutes: -240 };
  const food = {
    id: { provider: "bls", sourceId: "local-fixture" },
    name: "Captured oats",
    release: "BLS fixture",
    preparation: "raw",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 100, proteinG: 2, availableCarbohydratesG: 18, fatG: 1, fiberG: 2 },
    },
  } as const;
  const large = createDiaryItem("stable-item", food, { amount: 75, unit: "g" });
  const small = createDiaryItem("stable-item", food, { amount: 50, unit: "g" });
  // Preserve the stored nutrient values even if a newer catalog would recalculate the amount.
  const phoneItem = { ...large, nutrients: { ...large.nutrients, kcal: 76.125 } };
  const accountItem = { ...small, nutrients: { ...small.nutrients, kcal: null, proteinG: 2.125 } };
  const phone = { id: key.id, ...day, items: [{ ...phoneItem, future: "opaque-item" }] };
  const account = {
    ...key,
    revision: 2,
    state: "live",
    content: { id: key.id, ...day, items: [accountItem], future: "opaque-meal" },
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'account', 'lineage', 2, 2)`);
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify({
      key,
      baseRevision: 1,
      base: null,
      pending: { op: "put", submissionId: "latest", content: phone },
      attempt: null,
      blocked: {
        submission: { ...key, op: "put", baseRevision: 1, submissionId: "prior", content: phone },
        result: {
          submissionId: "prior",
          status: "conflict",
          reason: "stale",
          current: { ...key, revision: 2, state: "unavailable" },
        },
      },
    }),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    account.revision,
    JSON.stringify(account),
  );
  const saved = db.prepare("SELECT content FROM edo_sync_outbox").get();
  db.exec("PRAGMA query_only = ON");
  const review = readSyncBlocker(journal, null);
  if (review.state !== "blocked") throw new Error("Expected a tracked meal conflict");
  expect(review.meal).toEqual({
    phone: { state: "live", meal: { ...day, items: [phoneItem] } },
    account: { state: "live", meal: { ...day, items: [accountItem] } },
  });
  expect(db.prepare("SELECT content FROM edo_sync_outbox").get()).toEqual(saved);
  db.exec("PRAGMA query_only = OFF");

  const setAccount = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  const malformed = {
    ...account,
    content: { ...account.content, items: [accountItem, accountItem] },
  };
  setAccount.run(2, JSON.stringify(malformed));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    meal: { account: { state: "unavailable" } },
  });
  setAccount.run(3, JSON.stringify({ ...key, revision: 3, state: "deleted" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    meal: { account: { state: "deleted" } },
  });
});

it("shows a recoverable status when reading the journal fails", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await open(db);
  const { journal } = diary.sync;
  expect(readSyncBlocker(journal, null)).toEqual({ state: "empty", next: null });
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'account', 'lineage', 2, 1);
    ALTER TABLE edo_sync_outbox RENAME TO unreadable_test_outbox`);
  expect(syncBlockerNotice(journal)).toBe("error");
  expect(readSyncBlocker(journal, null)).toEqual({ state: "error", next: null });
});

it("reviews captured recipe yields and ingredients without changing the saved conflict", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const key = { kind: "recipe", id: "captured-recipe" };
  const food = {
    id: { provider: "bls", sourceId: "fixture-oats" },
    name: "Captured oats",
    release: "recipe-fixture",
    preparation: "raw",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 100, proteinG: 0, availableCarbohydratesG: null, fatG: 1, fiberG: 2 },
    },
  } as const;
  const phoneItem = createDiaryItem("recipe-item-1", food, { amount: 123.125, unit: "g" });
  const accountItem = createDiaryItem("recipe-item-1", food, { amount: 89.25, unit: "g" });
  const phoneIngredients = [{ ...phoneItem, nutrients: { ...phoneItem.nutrients, kcal: 128.125 } }];
  const accountIngredients = [
    { ...accountItem, nutrients: { ...accountItem.nutrients, kcal: null } },
  ];
  const phone = {
    id: key.id,
    name: "Phone oats",
    servings: 2.125,
    cookedWeightG: 458.002,
    ingredients: phoneIngredients.map((item) => ({ ...item, future: "opaque phone ingredient" })),
    future: "opaque phone recipe",
  };
  const account = {
    ...key,
    revision: 2,
    state: "live",
    content: {
      id: key.id,
      name: "Account oats",
      servings: 1.875,
      ingredients: accountIngredients.map((item) => ({
        ...item,
        future: "opaque account ingredient",
      })),
      future: "opaque account recipe",
    },
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'fixture-account', 'fixture-lineage', 2, 2)`);
  const blocked = {
    key,
    baseRevision: 1,
    base: null,
    pending: { op: "put", submissionId: "latest", content: phone },
    attempt: null,
    blocked: {
      submission: {
        ...key,
        baseRevision: 1,
        submissionId: "older",
        op: "put",
        content: { ...phone, name: "Older phone name" },
      },
      result: {
        submissionId: "older",
        status: "conflict",
        reason: "stale",
        current: { ...key, revision: 2, state: "unavailable" },
      },
    },
  };
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify(blocked),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    account.revision,
    JSON.stringify(account),
  );

  const before = db.prepare("SELECT content FROM edo_sync_outbox").get();
  db.exec("PRAGMA query_only = ON");
  const review = readSyncBlocker(journal, null);
  expect(review).toMatchObject({ state: "blocked", kind: "recipe" });
  if (review.state !== "blocked") throw new Error("Expected a recipe conflict");
  expect(review.recipe).toEqual({
    phone: {
      state: "live",
      recipe: {
        name: "Phone oats",
        servings: 2.125,
        cookedWeightG: 458.002,
        ingredients: phoneIngredients,
      },
    },
    account: {
      state: "live",
      recipe: { name: "Account oats", servings: 1.875, ingredients: accountIngredients },
    },
  });
  expect(db.prepare("SELECT content FROM edo_sync_outbox").get()).toEqual(before);
  db.exec("PRAGMA query_only = OFF");

  const replace = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  const impossibleYield = { ...account, content: { ...account.content, cookedWeightG: -1 } };
  replace.run(2, JSON.stringify(impossibleYield));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    recipe: { account: { state: "unavailable" } },
  });
  replace.run(3, JSON.stringify({ ...key, revision: 3, state: "deleted" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    recipe: { account: { state: "deleted" } },
  });
});

it("reviews both saved meal copies without recalculating or modifying their captured items", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const key = { kind: "meal-template", id: "template" };
  const food = {
    id: { provider: "bls", sourceId: "fixture-oats" },
    name: "Captured oats",
    release: "fixture-release",
    preparation: "raw",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 100, proteinG: 0, availableCarbohydratesG: null, fatG: 1, fiberG: 2 },
    },
  } as const;
  const captured = createDiaryItem("extra-item", food, { unit: "g", amount: 89.125 });
  const phoneItems = Array.from({ length: 21 }, (_, index) => ({
    ...captured,
    id: `item-${index + 1}`,
    nutrients: { ...captured.nutrients, kcal: index === 20 ? 0 : 92.125 },
  }));
  const accountItems = [{ ...captured, nutrients: { ...captured.nutrients, kcal: null } }];
  const phone = {
    id: key.id,
    name: "Latest phone breakfast",
    items: phoneItems.map((item) => ({ ...item, opaque: "not a displayed field" })),
    opaque: "private fixture",
  };
  const account = {
    ...key,
    revision: 3,
    state: "live",
    content: { id: key.id, name: "Latest account breakfast", items: accountItems },
  };
  const blocked = {
    key,
    baseRevision: 1,
    base: null,
    pending: { op: "put", submissionId: "latest-phone", content: phone },
    attempt: null,
    blocked: {
      submission: {
        ...key,
        baseRevision: 1,
        submissionId: "original-phone",
        op: "put",
        content: { ...phone, name: "Previous phone breakfast" },
      },
      result: {
        submissionId: "original-phone",
        status: "conflict",
        reason: "stale",
        current: {
          ...account,
          revision: 2,
          content: { ...account.content, name: "Previous account breakfast" },
        },
      },
    },
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'fixture-account', 'fixture-lineage', 3, 3)`);
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify(blocked),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    account.revision,
    JSON.stringify(account),
  );
  db.exec("PRAGMA query_only = ON");
  const review = readSyncBlocker(journal, null);
  if (review.state !== "blocked" || review.savedMeal?.phone.state !== "live") {
    throw new Error("Expected a saved meal comparison");
  }
  expect(review.savedMeal).toEqual({
    phone: { state: "live", template: { name: phone.name, items: phoneItems } },
    account: { state: "live", template: { name: account.content.name, items: accountItems } },
  });
  expect(reviewItemPage(review.savedMeal.phone.template.items, 1).items).toEqual(
    phoneItems.slice(20),
  );
  expect(db.prepare("SELECT content FROM edo_sync_outbox").get()).toEqual({
    content: JSON.stringify(blocked),
  });
  expect(db.prepare("SELECT content FROM edo_sync_remote").get()).toEqual({
    content: JSON.stringify(account),
  });
  db.exec("PRAGMA query_only = OFF");

  const updateRemote = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  updateRemote.run(3, JSON.stringify({ ...account, content: { ...account.content, id: "other" } }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    savedMeal: { account: { state: "unavailable" } },
  });
  db.exec("UPDATE edo_sync_binding SET observed_revision = 4, cursor = 4");
  updateRemote.run(4, JSON.stringify({ ...key, revision: 4, state: "deleted" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    savedMeal: { account: { state: "deleted" } },
  });
  db.exec("DELETE FROM edo_sync_remote");
  db.prepare("UPDATE edo_sync_outbox SET content = ?").run(
    JSON.stringify({
      ...blocked,
      pending: { op: "delete", submissionId: "remove-phone" },
      blocked: {
        ...blocked.blocked,
        result: {
          submissionId: "original-phone",
          status: "rejected",
          code: "invalid-content",
          message: "Fixture refusal detail",
        },
      },
    }),
  );
  expect(readSyncBlocker(journal, null)).toMatchObject({
    savedMeal: { phone: { state: "deleted" }, account: { state: "unknown" } },
  });
});

it("compares captured nutrition target revisions with their original dates and precision", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const key = { kind: "nutrition-target", id: "target-revision" };
  const phone = {
    effectiveDay: "2026-11-04",
    configuredAt: Date.UTC(2026, 10, 3, 23, 30, 0, 3),
    mode: "manual",
    target: { kcal: 2150.125, proteinG: 125.03125, fatG: 0, availableCarbohydratesG: 412.5 },
  };
  const account = {
    effectiveDay: "2026-11-05",
    configuredAt: Date.UTC(2026, 10, 4, 23, 30, 0, 4),
    mode: "calculated",
    target: { kcal: 2020.5, proteinG: 120.125, fatG: 50, availableCarbohydratesG: 272.5 },
  };
  const deviceContent = {
    id: key.id,
    ...phone,
    input: "private calculation fixture",
    target: { ...phone.target, future: "private nutrient fixture" },
  };
  const latest = { ...key, revision: 3, state: "live", content: { id: key.id, ...account } };
  const entry = {
    key,
    baseRevision: 1,
    base: null,
    pending: { op: "put", submissionId: "latest-target", content: deviceContent },
    attempt: null,
    blocked: {
      submission: {
        ...key,
        baseRevision: 1,
        submissionId: "previous-target",
        op: "put",
        content: { ...deviceContent, effectiveDay: "2026-11-03" },
      },
      result: {
        submissionId: "previous-target",
        status: "conflict",
        reason: "stale",
        current: { ...latest, revision: 2, content: { id: key.id, ...phone } },
      },
    },
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'fixture-account', 'fixture-lineage', 3, 3)`);
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify(entry),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    latest.revision,
    JSON.stringify(latest),
  );
  db.exec("PRAGMA query_only = ON");
  expect(readSyncBlocker(journal, null)).toEqual({
    state: "blocked",
    kind: "nutrition-target",
    reason: "stale",
    operation: "put",
    next: null,
    nutritionTarget: {
      phone: { state: "live", snapshot: phone },
      account: { state: "live", snapshot: account },
    },
  });
  expect(db.prepare("SELECT content FROM edo_sync_outbox").get()).toEqual({
    content: JSON.stringify(entry),
  });
  expect(db.prepare("SELECT content FROM edo_sync_remote").get()).toEqual({
    content: JSON.stringify(latest),
  });
  db.exec("PRAGMA query_only = OFF");

  const update = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  update.run(3, JSON.stringify({ ...latest, content: { ...latest.content, id: "other" } }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    nutritionTarget: { account: { state: "unavailable" } },
  });
  update.run(
    3,
    JSON.stringify({
      ...latest,
      content: { ...latest.content, target: { ...account.target, proteinG: -1 } },
    }),
  );
  expect(readSyncBlocker(journal, null)).toMatchObject({
    nutritionTarget: { account: { state: "unavailable" } },
  });
  db.exec("UPDATE edo_sync_binding SET observed_revision = 4, cursor = 4");
  update.run(4, JSON.stringify({ ...key, revision: 4, state: "deleted" }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    nutritionTarget: { account: { state: "deleted" } },
  });
});

it("compares the saved custom food copies without converting nutrition or exposing extra fields", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const key = { kind: "custom-food", id: "fixture-soup" };
  const nutrients = {
    kcal: 111.125,
    proteinG: 4.25,
    availableCarbohydratesG: null,
    fatG: 0,
    fiberG: 1.125,
  };
  const phone = {
    name: "Phone soup",
    preparation: "prepared",
    nutrition: {
      basis: "per-portion",
      portionSize: { amount: 240.5, unit: "ml" },
      gramsPerMilliliter: 1.025,
      nutrients,
    },
  };
  const account = {
    name: "Account soup",
    preparation: "cooked",
    nutrition: { basis: "per-100-g", nutrients: { ...nutrients, kcal: 74.875 } },
  };
  const id = { provider: "local", sourceId: key.id };
  const deviceContent = {
    ...phone,
    id: { ...id, opaque: "future identifier field" },
    release: null,
    opaque: "private synthetic field",
    nutrition: { ...phone.nutrition, opaque: "private calculation field" },
  };
  const latest = {
    ...key,
    revision: 3,
    state: "live",
    content: { ...account, id, release: null },
  };
  const blockedSubmission = {
    ...key,
    baseRevision: 1,
    submissionId: "older-food-edit",
    op: "put",
    content: { ...deviceContent, name: "Older phone soup" },
  };
  const entry = {
    key,
    baseRevision: 1,
    base: null,
    pending: { op: "put", submissionId: "newer-food-edit", content: deviceContent },
    attempt: null,
    blocked: {
      submission: blockedSubmission,
      result: {
        submissionId: blockedSubmission.submissionId,
        status: "conflict",
        reason: "stale",
        current: {
          ...latest,
          revision: 2,
          content: { ...latest.content, name: "Older account soup" },
        },
      },
    },
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'fixture-account', 'fixture-lineage', 3, 3)`);
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify(entry),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    latest.revision,
    JSON.stringify(latest),
  );
  db.exec("PRAGMA query_only = ON");
  expect(readSyncBlocker(journal, null)).toEqual({
    state: "blocked",
    kind: key.kind,
    reason: "stale",
    operation: "put",
    next: null,
    customFood: {
      phone: { state: "live", food: phone },
      account: { state: "live", food: account },
    },
  });
  expect(db.prepare("SELECT content FROM edo_sync_outbox").get()?.content).toBe(
    JSON.stringify(entry),
  );
  expect(db.prepare("SELECT content FROM edo_sync_remote").get()?.content).toBe(
    JSON.stringify(latest),
  );
  db.exec("PRAGMA query_only = OFF");

  const update = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  for (const badId of [
    { ...id, sourceId: "another-food" },
    { ...id, provider: "open-food-facts" },
  ]) {
    update.run(3, JSON.stringify({ ...latest, content: { ...latest.content, id: badId } }));
    expect(readSyncBlocker(journal, null)).toMatchObject({
      customFood: { account: { state: "unavailable" } },
    });
  }
  db.exec("UPDATE edo_sync_binding SET observed_revision = 4, cursor = 4");
  update.run(4, JSON.stringify({ ...key, revision: 4, state: "deleted" }));
  db.prepare("UPDATE edo_sync_outbox SET content = ?").run(
    JSON.stringify({ ...entry, pending: { op: "delete", submissionId: "phone-delete" } }),
  );
  expect(readSyncBlocker(journal, null)).toMatchObject({
    customFood: { phone: { state: "deleted" }, account: { state: "deleted" } },
  });
});

it("reviews saved favorite membership separately from optional captured food details", async () => {
  using db = new DatabaseSync(":memory:");
  const {
    sync: { journal },
  } = await open(db);
  const id = { provider: "open-food-facts", sourceId: "00042" };
  const key = { kind: "favorite", id: JSON.stringify([id.provider, id.sourceId]) };
  const food = {
    id,
    name: "Saved soup",
    release: "saved-release",
    preparation: "prepared",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 61, proteinG: 4, availableCarbohydratesG: null, fatG: 0, fiberG: 1 },
    },
  };
  const latest = { ...key, revision: 3, state: "live", content: id };
  const blocked = {
    submission: { ...key, baseRevision: 1, submissionId: "older-favorite", op: "put", content: id },
    result: { submissionId: "older-favorite", status: "conflict", reason: "stale", current: null },
  };
  const device = {
    ...id,
    food: { ...food, opaque: "future food field" },
    opaque: "private fixture",
  };
  const entry = {
    key,
    baseRevision: 1,
    base: null,
    pending: { op: "put", submissionId: "newer-favorite", content: device },
    attempt: null,
    blocked,
  };
  db.exec(`INSERT INTO edo_sync_binding
    VALUES (1, 'https://example.test', 'fixture-account', 'fixture-lineage', 3, 3)`);
  db.prepare("INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)").run(
    key.kind,
    key.id,
    JSON.stringify(entry),
  );
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    latest.revision,
    JSON.stringify(latest),
  );
  db.exec("PRAGMA query_only = ON");
  expect(readSyncBlocker(journal, null)).toEqual({
    state: "blocked",
    kind: key.kind,
    reason: "stale",
    operation: "put",
    next: null,
    favorite: {
      phone: { state: "live", favorite: { id, details: "captured", name: food.name } },
      account: { state: "live", favorite: { id, details: "missing" } },
    },
  });
  expect(db.prepare("SELECT content FROM edo_sync_outbox").get()?.content).toBe(
    JSON.stringify(entry),
  );
  expect(db.prepare("SELECT content FROM edo_sync_remote").get()?.content).toBe(
    JSON.stringify(latest),
  );
  db.exec("PRAGMA query_only = OFF");

  const update = db.prepare("UPDATE edo_sync_remote SET revision = ?, content = ?");
  const bls = { provider: "bls", sourceId: "F110100" };
  expect(
    readFavoriteSnapshot(
      { ...bls, food: { ...food, id: bls } },
      JSON.stringify([bls.provider, bls.sourceId]),
    ),
  ).toEqual({ id: bls, details: "unavailable" });
  for (const captured of [
    { ...food, id: { ...id, provider: "local" } },
    { ...food, id: { ...id, sourceId: "42" } },
    { ...food, nutrition: null },
    { ...food, release: null },
    null,
  ]) {
    update.run(3, JSON.stringify({ ...latest, content: { ...id, food: captured } }));
    expect(readSyncBlocker(journal, null)).toMatchObject({
      favorite: { account: { state: "live", favorite: { id, details: "unavailable" } } },
    });
  }
  const saveOutbox = db.prepare("UPDATE edo_sync_outbox SET content = ?");
  saveOutbox.run(
    JSON.stringify({
      ...entry,
      blocked: {
        ...blocked,
        result: { ...blocked.result, current: { ...latest, content: { ...id, food } } },
      },
    }),
  );
  expect(readSyncBlocker(journal, null)).toMatchObject({
    favorite: { account: { state: "live", favorite: { id, details: "unavailable" } } },
  });
  update.run(3, JSON.stringify({ ...latest, content: { ...id, sourceId: "42", food } }));
  expect(readSyncBlocker(journal, null)).toMatchObject({
    favorite: { account: { state: "unavailable" } },
  });
  saveOutbox.run(JSON.stringify(entry));
  db.exec("DELETE FROM edo_sync_remote");
  expect(readSyncBlocker(journal, null)).toMatchObject({
    favorite: { account: { state: "unknown" } },
  });

  const accountDeletedAt = (revision: number) => ({
    ...key,
    revision,
    state: "deleted",
  });
  const recordDeletionReceipt = (revision: number) =>
    saveOutbox.run(
      JSON.stringify({
        ...entry,
        blocked: {
          ...blocked,
          result: { ...blocked.result, reason: "deleted", current: accountDeletedAt(revision) },
        },
      }),
    );
  recordDeletionReceipt(2);
  db.prepare("INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)").run(
    key.kind,
    key.id,
    3,
    JSON.stringify({ ...latest, content: { ...id, food } }),
  );
  expect(readSyncBlocker(journal, null)).toMatchObject({
    favorite: {
      account: { state: "live", favorite: { id, details: "captured", name: food.name } },
    },
  });
  recordDeletionReceipt(3);
  expect(readSyncBlocker(journal, null)).toMatchObject({
    favorite: { account: { state: "unavailable" } },
  });

  update.run(4, JSON.stringify(accountDeletedAt(4)));
  db.exec("UPDATE edo_sync_binding SET observed_revision = 4, cursor = 4");
  saveOutbox.run(
    JSON.stringify({ ...entry, pending: { op: "delete", submissionId: "phone-delete" } }),
  );
  expect(readSyncBlocker(journal, null)).toMatchObject({
    favorite: { phone: { state: "deleted" }, account: { state: "deleted" } },
  });
});
