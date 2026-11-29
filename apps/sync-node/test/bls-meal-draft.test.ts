import { execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { CatalogDatabase } from "@edo/catalog-import/bls-search";
import { expect, test } from "vitest";
import { resolveBlsMealDraft } from "../src/bls-meal-draft.ts";

const seedPath = fileURLToPath(new URL("../../mobile/assets/bls.sqlite", import.meta.url));

function catalog(db: DatabaseSync): CatalogDatabase {
  return {
    async getAllAsync<T>(sql: string, parameter: string): Promise<T[]> {
      return db.prepare(sql).all(parameter) as T[];
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

test("uses the shipped bilingual catalog and preserves declared portions and source order", async () => {
  using db = new DatabaseSync(seedPath, { readOnly: true });
  const germanName = "Apfelkuchen Sandmasse";
  const englishName = "Apple pie sand batter";
  const stated = { amount: 125.5, unit: "g", quality: "stated" };
  const estimate = { amount: 0.5, unit: "portion", quality: "estimated" };
  const german = await resolveBlsMealDraft(
    catalog(db),
    [
      { name: germanName, portion: stated, confidence: 0.95 },
      { name: "Zirkonquarzphantasiesuppe", portion: null, confidence: null },
      { name: germanName, portion: estimate, confidence: 0.4 },
    ],
    "de",
  );
  const english = await resolveBlsMealDraft(
    catalog(db),
    [{ name: englishName, portion: stated, confidence: 0.95 }],
    "en",
  );

  const id = { provider: "bls", sourceId: "D130100" };
  expect(german).toMatchObject([
    {
      name: germanName,
      portion: stated,
      confidence: 0.95,
      catalog: { state: "matches", choices: [{ id, name: "Apfelkuchen (Sandmasse)" }] },
    },
    {
      name: "Zirkonquarzphantasiesuppe",
      portion: null,
      confidence: null,
      catalog: { state: "no-match" },
    },
    {
      name: germanName,
      portion: estimate,
      confidence: 0.4,
      catalog: { state: "matches", choices: [{ id }] },
    },
  ]);
  const [item] = english;
  expect(item).toMatchObject({
    name: englishName,
    portion: stated,
    catalog: {
      state: "matches",
      choices: [{ id, name: "Apple pie (sand cake batter)", release: "4.0-2025" }],
    },
  });
});

test("keeps ambiguous food choices bounded and distinguishes an unavailable catalog", async () => {
  const item = { name: "Apfel", portion: null, confidence: 0.7 };
  using db = new DatabaseSync(seedPath, { readOnly: true });
  const [draft] = await resolveBlsMealDraft(catalog(db), [item], "de");
  expect(draft?.catalog).toMatchObject({ state: "matches", hasMore: true });
  if (draft?.catalog.state !== "matches") throw new Error("Expected ambiguous BLS results");
  expect(draft.catalog.choices).toHaveLength(5);
  expect(new Set(draft.catalog.choices.map(({ id }) => id.sourceId)).size).toBe(5);

  const closed = new DatabaseSync(seedPath, { readOnly: true });
  closed.close();
  await expect(resolveBlsMealDraft(catalog(closed), [item], "de")).resolves.toEqual([
    { ...item, catalog: { state: "unavailable" } },
  ]);
});

test("starts no further catalog reads after a synchronous read consumes the remaining time", async () => {
  let time = 0;
  let lookups = 0;
  const expired = new Error("Draft expired");
  const db: CatalogDatabase = {
    async getAllAsync() {
      lookups += 1;
      time = 10;
      return [];
    },
  };
  const item = { name: "Apfel", portion: null, confidence: 0.8 };
  await expect(
    resolveBlsMealDraft(db, [item, item], "de", () => {
      if (time >= 10) throw expired;
    }),
  ).rejects.toBe(expired);
  expect(lookups).toBe(1);
});

test("withholds results and later reads if a pending catalog call is canceled", async () => {
  const canceled = new Error("Draft canceled");
  const controller = new AbortController();
  const started = deferred<void>();
  const pending = deferred<never[]>();
  let lookups = 0;
  const db: CatalogDatabase = {
    getAllAsync() {
      lookups += 1;
      started.resolve();
      return pending.promise;
    },
  };
  const item = { name: "Apple", portion: null, confidence: null };
  const result = resolveBlsMealDraft(db, [item, item], "en", () =>
    controller.signal.throwIfAborted(),
  );
  await started.promise;
  expect(lookups).toBe(1);
  controller.abort(canceled);
  pending.resolve([]);
  await expect(result).rejects.toBe(canceled);
  expect(lookups).toBe(1);
  await expect(
    resolveBlsMealDraft(db, [item], "en", () => controller.signal.throwIfAborted()),
  ).rejects.toBe(canceled);
  expect(lookups).toBe(1);
});

test("checks cancellation after the last catalog lookup before returning its result", async () => {
  const controller = new AbortController();
  const reason = new Error("Draft canceled");
  const db: CatalogDatabase = {
    async getAllAsync() {
      controller.abort(reason);
      return [];
    },
  };
  const item = { name: "Apple", portion: null, confidence: null };
  await expect(
    resolveBlsMealDraft(db, [item], "en", () => controller.signal.throwIfAborted()),
  ).rejects.toBe(reason);
});

test("keeps the extracted name without retaining the source during or after a catalog lookup", async () => {
  const fixture = fileURLToPath(new URL("./fixtures/bls-draft-retention.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ["--expose-gc", fixture], {
    env: {},
    timeout: 15_000,
  });
  expect(JSON.parse(stdout)).toEqual({
    pendingTranscriptRetained: false,
    completedTranscriptRetained: false,
    exactName: true,
  });
}, 20_000);

test("validates the entire extraction before issuing any catalog queries", async () => {
  let lookups = 0;
  const db: CatalogDatabase = {
    async getAllAsync() {
      lookups += 1;
      return [];
    },
  };
  const item = { name: "Banane", portion: null, confidence: 0.8 };
  const badExtractions = [
    Array.from({ length: 17 }, () => item),
    [item, { ...item, name: "a".repeat(161) }],
    [item, { ...item, confidence: 1.01 }],
    [item, { ...item, confidence: Number.NaN }],
    [item, { ...item, portion: { amount: 0, unit: "g", quality: "estimated" } }],
    [item, { ...item, portion: { amount: 2, unit: "servings", quality: "stated" } }],
    [item, { ...item, additionalField: true }],
    [item, null],
  ];
  for (const extraction of badExtractions) {
    await expect(resolveBlsMealDraft(db, extraction, "de")).rejects.toThrow(TypeError);
  }
  await expect(resolveBlsMealDraft(db, [], "de")).resolves.toEqual([]);
  expect(lookups).toBe(0);
});

test("uses the validated indexed batch when a caller provides an alternate iterator", async () => {
  let lookups = 0;
  const db: CatalogDatabase = {
    async getAllAsync() {
      lookups += 1;
      return [];
    },
  };
  const item = { name: "Apfel", portion: null, confidence: 1 };
  const changingLength = new Proxy([item], {
    get(target, key, receiver) {
      if (key !== "length") return Reflect.get(target, key, receiver);
      let reads = 0;
      return { valueOf: () => ++reads };
    },
  });
  await expect(resolveBlsMealDraft(db, changingLength, "de")).rejects.toThrow(TypeError);
  const skipped = [item, null];
  skipped[Symbol.iterator] = () => [item].values();
  await expect(resolveBlsMealDraft(db, skipped, "de")).rejects.toThrow(TypeError);
  expect(lookups).toBe(0);

  const repeated = [item];
  repeated[Symbol.iterator] = () => Array.from({ length: 17 }, () => item).values();
  await expect(resolveBlsMealDraft(db, repeated, "de")).resolves.toHaveLength(1);
  expect(lookups).toBe(1);
});
