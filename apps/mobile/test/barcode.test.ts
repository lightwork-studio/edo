import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDiaryItem, type PackagedFood } from "@edo/core";
import { openDiary, openPackagedFoodCache, type SqliteConnection } from "@edo/storage";
import { afterEach, expect, it, vi } from "vitest";
import {
  barcodeLookupOrder,
  barcodeNotice,
  barcodeNutritionSummary,
  expandUpcE,
  foodForPackagedProduct,
  lookupPackagedFood,
  readPackagedSelection,
  retainedProducts,
  revalidatePackagedSelection,
} from "../src/barcode";
import { httpsOrigin } from "../src/catalog-origin";
import { saveFood } from "../src/diary-view";
import { foodKey, resolveFavoriteFoods } from "../src/favorite-foods";
import { strings } from "../src/strings";

const product: PackagedFood = {
  id: { provider: "open-food-facts", sourceId: "synthetic-juice" },
  name: "Carrot juice",
  alternateName: "Möhrensaft",
  barcode: "034000470693",
  release: "fixture-2026-11-26",
  preparation: "as-sold",
  nutrition: {
    basis: "per-100-ml",
    nutrients: { kcal: 41, proteinG: 0, availableCarbohydratesG: null, fatG: null, fiberG: null },
  },
};

it("keeps calories tied to their reference and shows the measured barcode portion", () => {
  if (!product.nutrition) throw new Error("Fixture requires nutrition");
  const nutrients = product.nutrition.nutrients;
  const summary = (
    basis: "per-100-g" | "per-100-ml" | "per-portion",
    unit: "g" | "ml",
    amount = 25.75,
  ) =>
    barcodeNutritionSummary(
      { ...product, nutrition: { basis, nutrients, portionSize: { amount, unit } } },
      strings.de,
      "de-DE",
    );
  expect(summary("per-100-g", "g")).toBe(
    "41 kcal · Pro 100 g · 1 Portion = 25,75 g · Wie verkauft",
  );
  expect(summary("per-100-ml", "ml")).toBe(
    "41 kcal · Pro 100 ml · 1 Portion = 25,75 ml · Wie verkauft",
  );
  expect(summary("per-100-ml", "ml", 1.1 * 100)).toContain("1 Portion = 110 ml");
  expect(summary("per-portion", "g")).toBe("41 kcal · Pro Portion (25,75 g) · Wie verkauft");
  expect(barcodeNutritionSummary(product, strings.en, "en-GB")).toBe(
    "41 kcal · Per 100 ml · As sold",
  );
});

function testConnection(db: DatabaseSync): SqliteConnection {
  return {
    exec: (sql) => db.exec(sql),
    run(sql, ...parameters) {
      db.prepare(sql).run(...parameters);
    },
    get: (sql, ...parameters) => db.prepare(sql).get(...parameters),
    all: (sql, ...parameters) => db.prepare(sql).all(...parameters),
  };
}

function jsonResponse(data: unknown, status: number) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function jsonStream(body: ReadableStream<Uint8Array>): Response {
  const response = new Response(null, { headers: { "Content-Type": "application/json" } });
  return Object.defineProperty(response, "body", { value: body });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps barcode candidates and explicit zeros, and resolves barcode, name and ID offline", async () => {
  using db = new DatabaseSync(":memory:");
  const connection = testConnection(db);
  const cache = openPackagedFoodCache(connection);
  const alternate = {
    ...product,
    id: { ...product.id, sourceId: "alternate" },
    barcode: "0034000470693",
    nutrition: null,
  };
  const call = vi.fn(async () =>
    jsonResponse({ status: "found", products: [product, alternate] }, 200),
  );
  vi.stubGlobal("fetch", call);
  const input = {
    code: ` ${product.barcode}\n`,
    cache,
    keep: () => [],
    now: () => 100,
    signal: new AbortController().signal,
  };
  const found = await lookupPackagedFood({ ...input, origin: "https://example.test" });
  expect(found).toEqual({ status: "found", products: [product, alternate], cached: false });
  expect(call).toHaveBeenCalledWith(
    `https://example.test/catalog-preview/open-food-facts/barcodes/${product.barcode}`,
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  const reopened = openPackagedFoodCache(connection);
  const offline = await lookupPackagedFood({ ...input, origin: null, cache: reopened });
  expect(offline).toEqual({ status: "found", products: [product, alternate], cached: true });
  expect(call).toHaveBeenCalledTimes(1);
  expect(reopened.search("möhrensaft", 101)).toHaveLength(2);
  expect(
    reopened.findByIds([alternate.id.sourceId, "missing", alternate.id.sourceId], 101),
  ).toEqual([{ product: alternate, checkedAt: 100 }]);
  expect(foodForPackagedProduct(product).nutrition.nutrients.proteinG).toBe(0);
  expect(
    createDiaryItem("item", foodForPackagedProduct(alternate), { amount: 1, unit: "portion" })
      .nutrients.kcal,
  ).toBeNull();
});

it("uses an old local result if a recheck fails and preserves typed online misses", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  cache.save([product], 0, []);
  const call = vi.fn(async () => jsonResponse({ status: "not-found" }, 404));
  vi.stubGlobal("fetch", call);
  const input = {
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => 8 * 86400000,
    signal: new AbortController().signal,
  };
  await expect(lookupPackagedFood({ ...input, code: product.barcode })).resolves.toMatchObject({
    status: "found",
    cached: true,
  });
  await expect(lookupPackagedFood({ ...input, code: "44444444" })).resolves.toEqual({
    status: "not-found",
  });
  await expect(lookupPackagedFood({ ...input, code: "1234/5678" })).resolves.toEqual({
    status: "invalid",
  });
  expect(call).toHaveBeenCalledTimes(2);
});

it("rejects a response for a different barcode, broken origins and authorization-bearing URLs", async () => {
  expect(httpsOrigin("http://localhost:8787")).toBeNull();
  expect(httpsOrigin("https://someone:password@example.test")).toBeNull();
  expect(httpsOrigin("https://example.test/details")).toBeNull();
  expect(httpsOrigin("https://example.test/")).toBe("https://example.test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({ status: "found", products: [product] }, 200)),
  );
  const input = {
    code: "44444444",
    origin: "https://example.test",
    cache: null,
    keep: () => [],
    signal: new AbortController().signal,
  };
  await expect(lookupPackagedFood(input)).resolves.toEqual({ status: "unavailable" });
});

it("retains distinct Open Food Facts favorites and captures through both travel boundaries", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openDiary({
    connection: testConnection(db),
    async backupBeforeMigration() {
      throw new Error("A blank diary needs no backup");
    },
  });
  const food = foodForPackagedProduct(product);
  const legacyId = "legacy\0item";
  diary.setFavorite({ ...product.id, sourceId: "favorite" }, true);
  diary.setFavorite({ provider: "bls", sourceId: "bls-favorite" }, true);
  const captures = [
    ["2026-10-28", "outside-old", "open-food-facts"],
    ["2026-10-29", "oldest-in-window", "open-food-facts"],
    ["2026-11-27", product.id.sourceId, "open-food-facts"],
    ["2026-11-27", "bls-capture", "bls"],
    ["2026-11-28", product.id.sourceId, "open-food-facts"],
    ["2026-11-29", "next-local-date", "open-food-facts"],
    ["2026-11-29", legacyId, "open-food-facts"],
    ["2026-11-30", "outside-travel", "open-food-facts"],
  ] as const;
  for (const [index, [day, id, provider]] of captures.entries()) {
    const item = createDiaryItem(
      `item-${index}`,
      { ...food, id: { provider, sourceId: id } },
      { amount: 100, unit: "ml" },
    );
    diary.saveMeal({
      id: `meal-${index}`,
      localDay: day,
      occurredAt: Date.parse(`${day}T12:00:00Z`),
      items: [item],
    });
  }

  const retained = retainedProducts(diary, "2026-11-27");
  expect(retained).toHaveLength(5);
  expect(new Set(retained)).toEqual(
    new Set(["favorite", "oldest-in-window", product.id.sourceId, "next-local-date", legacyId]),
  );
});

it("keeps a favorite cached over budget and keeps a recent log after unpinning", async () => {
  using privateDb = new DatabaseSync(":memory:");
  using publicDb = new DatabaseSync(":memory:");
  const diary = await openDiary({
    connection: testConnection(privateDb),
    async backupBeforeMigration() {
      throw new Error("A blank diary needs no backup");
    },
  });
  const day = "2026-11-27";
  const cache = openPackagedFoodCache(testConnection(publicDb), 0);
  diary.setFavorite(product.id, true);
  cache.save([product], 10, retainedProducts(diary, day));
  const reopened = openPackagedFoodCache(testConnection(publicDb), 0);
  const found = await resolveFavoriteFoods({
    ids: diary.listFavorites(),
    localFoods: [],
    catalog: null,
    cache: reopened,
    language: "en",
    accessedAt: 11,
  });
  const food = found.byId.get(foodKey(product.id));
  if (!food) throw new Error("Expected to resolve the pinned food offline");
  const ids = ["item", "meal"].values();
  saveFood(
    diary,
    { kind: "add", food, day, occurredAt: Date.parse(`${day}T10:00:00Z`) },
    { amount: 100, unit: "ml" },
    () => ids.next().value ?? "",
  );
  diary.setFavorite(product.id, false);
  reopened.prune(retainedProducts(diary, day));
  expect(reopened.findByIds([product.id.sourceId], 12)).toHaveLength(1);
  reopened.prune(retainedProducts(diary, "2027-01-01"));
  expect(reopened.findByIds([product.id.sourceId], 13)).toEqual([]);
  expect(diary.listMeals(day)[0]?.items[0]?.nutrients.kcal).toBe(41);
});

it("keeps a known barcode available when a response is too large or has duplicate candidates", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  cache.save([product], 0, []);
  const input = {
    code: product.barcode,
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => 8 * 86400000,
    signal: new AbortController().signal,
  };
  const expected = { status: "found", products: [product], cached: true };
  const oversized = { ...product, name: "a".repeat(256 * 1024) };
  for (const products of [[oversized], [product, product]]) {
    const request = async () => jsonResponse({ status: "found", products }, 200);
    await expect(lookupPackagedFood({ ...input, request })).resolves.toEqual(expected);
  }
  const limited = async () => jsonResponse({ status: "rate-limited" }, 429);
  await expect(lookupPackagedFood({ ...input, request: limited })).resolves.toEqual(expected);
});

it("preserves the cache after malformed UTF-8 but accepts valid Unicode product names", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  cache.save([product], 0, []);
  const now = 8 * 86400000;
  const input = {
    code: product.barcode,
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => now,
    signal: new AbortController().signal,
  };
  const incoming = {
    status: "found",
    source: "catalog",
    releaseManifestSha256: "a".repeat(64),
    products: [{ ...product, name: "M~hrensaft" }],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(incoming));
  bytes[bytes.indexOf(0x7e)] = 0xff;
  const request = async () =>
    jsonStream(
      new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(bytes);
          stream.close();
        },
      }),
    );
  await expect(lookupPackagedFood({ ...input, request })).resolves.toEqual({
    status: "found",
    products: [product],
    cached: true,
  });
  expect(cache.findByIds([product.id.sourceId], now)).toEqual([{ product, checkedAt: 0 }]);

  const updated = { ...product, name: "Möhrensaft �" };
  const valid = async () => jsonResponse({ ...incoming, products: [updated] }, 200);
  await expect(lookupPackagedFood({ ...input, request: valid })).resolves.toEqual({
    status: "found",
    products: [updated],
    cached: false,
  });
  expect(cache.findByIds([product.id.sourceId], now)).toEqual([
    { product: updated, checkedAt: now },
  ]);
});

it("keeps a complete barcode group with over 100 products available offline", async () => {
  const aliasBarcode = `0${product.barcode}`;
  const aliases = Array.from({ length: 100 }, (_, position) => ({
    ...product,
    id: { ...product.id, sourceId: `candidate-${String(position).padStart(3, "0")}` },
    name: `Juice variant ${position + 1}`,
    barcode: aliasBarcode,
  }));
  const retired = { ...product, id: { ...product.id, sourceId: "retired" } };
  const products = [product, ...aliases];
  const request = vi.fn(async () =>
    jsonResponse(
      { status: "found", source: "catalog", releaseManifestSha256: "a".repeat(64), products },
      200,
    ),
  );
  const input = {
    code: product.barcode,
    origin: "https://example.test",
    keep: () => [retired.id.sourceId],
    now: () => 8 * 86400000,
    signal: new AbortController().signal,
    request,
  };
  const directory = await mkdtemp(join(tmpdir(), "edo-barcode-groups-"));
  try {
    const filename = join(directory, "cache.sqlite");
    {
      using db = new DatabaseSync(filename);
      const cache = openPackagedFoodCache(testConnection(db));
      cache.save([retired], 0, []);
      await expect(lookupPackagedFood({ ...input, cache })).resolves.toEqual({
        status: "found",
        products,
        cached: false,
      });
    }
    using db = new DatabaseSync(filename);
    const cache = openPackagedFoodCache(testConnection(db));
    await expect(lookupPackagedFood({ ...input, origin: null, cache })).resolves.toEqual({
      status: "found",
      products,
      cached: true,
    });
    expect(cache.findByIds([retired.id.sourceId], input.now())).toMatchObject([
      { product: retired },
    ]);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("refreshes only the selected source and keeps both diary snapshots after cache eviction", async () => {
  using privateDb = new DatabaseSync(":memory:");
  using publicDb = new DatabaseSync(":memory:");
  const options = {
    connection: testConnection(privateDb),
    async backupBeforeMigration() {
      throw new Error("A blank or current diary needs no backup");
    },
  };
  const diary = await openDiary(options);
  const cache = openPackagedFoodCache(testConnection(publicDb), 0);
  const day = "2026-11-27";
  const prior = foodForPackagedProduct(product);
  const { id, barcode } = product;
  const latestNutrition = {
    basis: "per-100-g",
    nutrients: { kcal: 142, proteinG: 6, availableCarbohydratesG: 15, fatG: 1, fiberG: null },
  } as const;
  const current = { ...product, release: "fixture-2026-12-04", nutrition: latestNutrition };
  const sibling = { ...current, id: { ...id, sourceId: "same-code" }, name: "Different food" };
  const first = {
    kind: "add",
    food: prior,
    day,
    occurredAt: Date.parse(`${day}T09:00:00Z`),
  } as const;
  const ids = ["item-a", "meal-a", "item-b", "meal-b"].values();
  const nextId = () => ids.next().value ?? "";
  saveFood(diary, first, { amount: 100, unit: "ml" }, nextId);
  cache.save([product], 0, retainedProducts(diary, day));
  expect(readPackagedSelection(prior, cache, 1)).toEqual({ food: prior, recheck: null });

  const now = 8 * 86400000;
  // A complete lookup sees only a fresh sibling while the diary has retained the selected row.
  cache.saveBarcodeCandidates(barcode, [sibling], now, [id.sourceId, sibling.id.sourceId]);
  expect(cache.lookupBarcode(barcode, now)).toEqual([{ product: sibling, checkedAt: now }]);
  const stale = readPackagedSelection(prior, cache, now);
  expect(stale.food).toEqual(prior);
  const selected = stale.recheck;
  expect(selected).toEqual(product);
  if (!selected) throw new Error("Expected an older selected product");
  const request = vi.fn(async () =>
    jsonResponse({ status: "found", products: [sibling, current] }, 200),
  );
  const resolved = await revalidatePackagedSelection(selected, {
    origin: "https://example.test",
    cache,
    keep: () => retainedProducts(diary, day),
    now: () => now,
    request,
    signal: new AbortController().signal,
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(resolved).toEqual(foodForPackagedProduct(current));
  // The row shown before the recheck can still be tapped after the cache changes.
  const selection = readPackagedSelection(prior, cache, now);
  expect(selection).toEqual({ food: foodForPackagedProduct(current), recheck: null });
  const later = now + 8 * 86400000;
  const offlineSelection = readPackagedSelection(prior, cache, later);
  expect(offlineSelection).toEqual({ food: foodForPackagedProduct(current), recheck: current });
  saveFood(
    diary,
    { ...first, food: offlineSelection.food, occurredAt: first.occurredAt + 3600000 },
    { amount: 50, unit: "g" },
    nextId,
  );

  cache.prune([]);
  expect(cache.findByIds([id.sourceId], later)).toEqual([]);
  const reopened = await openDiary(options);
  const items = reopened.listMeals(day).flatMap((meal) => meal.items);
  expect(items).toMatchObject([
    {
      food: { id, release: product.release, nutrition: { basis: "per-100-ml" } },
      portion: { amount: 100, unit: "ml" },
      nutrients: { kcal: 41 },
    },
    {
      food: { id, release: current.release, nutrition: { basis: "per-100-g" } },
      portion: { amount: 50, unit: "g" },
      nutrients: { kcal: 71 },
    },
  ]);
});

it("keeps the tapped snapshot when the packaged cache cannot confirm its identity", () => {
  const food = foodForPackagedProduct(product);
  const findByIds = vi.fn(() => [
    { product: { ...product, id: { ...product.id, sourceId: "another-product" } }, checkedAt: 1 },
  ]);
  expect(readPackagedSelection(food, { findByIds }, 1)).toEqual({ food, recheck: null });
  findByIds.mockImplementationOnce(() => {
    throw new Error("Cache unavailable");
  });
  expect(readPackagedSelection(food, { findByIds }, 1)).toEqual({ food, recheck: null });
  expect(readPackagedSelection(food, null, 1)).toEqual({ food, recheck: null });
});

it("keeps the selected local product when the refresh is unavailable, missing or canceled", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  cache.save([product], 0, []);
  const now = 8 * 86400000;
  const controller = new AbortController();
  const options = {
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => now,
    signal: controller.signal,
  };
  const sibling = { ...product, id: { ...product.id, sourceId: "sibling" } };
  expect(
    await revalidatePackagedSelection(product, {
      ...options,
      request: async () => {
        throw new Error("Offline");
      },
    }),
  ).toBeNull();
  expect(
    await revalidatePackagedSelection(product, {
      ...options,
      request: async () => jsonResponse({ status: "found", products: [sibling] }, 200),
    }),
  ).toBeNull();
  expect(
    await revalidatePackagedSelection(product, {
      ...options,
      request: async () => {
        controller.abort();
        return jsonResponse({ status: "found", products: [{ ...product, name: "Updated" }] }, 200);
      },
    }),
  ).toBeNull();
  expect(cache.findByIds([product.id.sourceId], now)).toEqual([{ product, checkedAt: 0 }]);
});

it("refreshes an overlong catalog barcode through its canonical alias", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  const padded = { ...product, barcode: `${"0".repeat(65)}${product.barcode}` };
  cache.save([padded], 0, []);
  const updated = { ...padded, name: "Updated juice" };
  const request = vi.fn(async () => jsonResponse({ status: "found", products: [updated] }, 200));
  const options = {
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => 8 * 86400000,
    signal: new AbortController().signal,
    request,
  };
  await expect(lookupPackagedFood({ ...options, code: padded.barcode })).resolves.toEqual({
    status: "invalid",
  });
  expect(request).not.toHaveBeenCalled();
  await expect(revalidatePackagedSelection(padded, options)).resolves.toEqual(
    foodForPackagedProduct(updated),
  );
  expect(request).toHaveBeenCalledWith(
    "https://example.test/catalog-preview/open-food-facts/barcodes/0034000470693",
    expect.anything(),
  );
});

it("replaces offline scan candidates only for a complete catalog response", async () => {
  using db = new DatabaseSync(":memory:");
  const adapter = testConnection(db);
  const retired = { ...product, id: { ...product.id, sourceId: "retired" }, name: "Retired juice" };
  const cache = openPackagedFoodCache(adapter);
  cache.save([retired], 0, []);
  const input = {
    code: retired.barcode,
    origin: "https://example.test",
    cache,
    keep: () => [retired.id.sourceId],
    now: () => 8 * 86400000,
    signal: new AbortController().signal,
  };
  const catalog = async () =>
    jsonResponse(
      {
        status: "found",
        source: "catalog",
        releaseManifestSha256: "a".repeat(64),
        products: [product],
      },
      200,
    );
  await lookupPackagedFood({ ...input, request: catalog });
  const reopened = openPackagedFoodCache(adapter);
  await expect(lookupPackagedFood({ ...input, cache: reopened, origin: null })).resolves.toEqual({
    status: "found",
    products: [product],
    cached: true,
  });
  expect(reopened.search("retired", input.now())).toEqual([{ product: retired, checkedAt: 0 }]);
});

it("stops a timed-out lookup and leaves the cached candidate available", async () => {
  vi.useFakeTimers();
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  cache.save([product], 0, []);
  const request = vi.fn<typeof fetch>(
    (_, init) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      ),
  );
  const lookup = lookupPackagedFood({
    code: product.barcode,
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => 8 * 86400000,
    signal: new AbortController().signal,
    request,
  });
  await vi.advanceTimersByTimeAsync(5000);
  await expect(lookup).resolves.toEqual({ status: "found", products: [product], cached: true });
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});

it("returns the cached candidate at the deadline even if fetch resolves after abort", async () => {
  vi.useFakeTimers();
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  cache.save([product], 0, []);
  const now = 8 * 86400000;
  const bodyCancelled = vi.fn();
  let respond!: (response: Response) => void;
  const request = vi.fn<typeof fetch>(
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  const onResult = vi.fn();
  const lookup = lookupPackagedFood({
    code: product.barcode,
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => now,
    signal: new AbortController().signal,
    request,
  }).then(onResult);
  await vi.advanceTimersByTimeAsync(5000);
  expect(onResult).toHaveBeenCalledWith({ status: "found", products: [product], cached: true });

  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(
        new TextEncoder().encode(
          JSON.stringify({
            status: "found",
            products: [{ ...product, name: "Late product" }],
          }),
        ),
      );
    },
    cancel: bodyCancelled,
  });
  respond(jsonStream(body));
  await lookup;
  await vi.advanceTimersByTimeAsync(0);
  expect(bodyCancelled).toHaveBeenCalledOnce();
  expect(cache.findByIds([product.id.sourceId], now)).toEqual([{ product, checkedAt: 0 }]);
});

it("cancels a stalled response body at the lookup deadline", async () => {
  vi.useFakeTimers();
  const bodyCancelled = vi.fn();
  const body = new ReadableStream<Uint8Array>({ cancel: bodyCancelled });
  const onResult = vi.fn();
  void lookupPackagedFood({
    code: product.barcode,
    origin: "https://example.test",
    cache: null,
    keep: () => [],
    signal: new AbortController().signal,
    request: async () => jsonStream(body),
  }).then(onResult);
  await vi.advanceTimersByTimeAsync(5000);
  expect(onResult).toHaveBeenCalledWith({ status: "unavailable" });
  expect(bodyCancelled).toHaveBeenCalledOnce();
});

it("saves a selected barcode portion with the captured day, offset, and nutrient snapshot", async () => {
  using privateDb = new DatabaseSync(":memory:");
  const open = () =>
    openDiary({
      connection: testConnection(privateDb),
      async backupBeforeMigration() {
        throw new Error("A blank test diary needs no backup");
      },
    });
  const diary = await open();
  const entry = {
    kind: "add" as const,
    food: foodForPackagedProduct(product),
    day: "2026-11-27",
    occurredAt: Date.parse("2026-11-28T04:30:00Z"),
    utcOffsetMinutes: -300,
  };
  const ids = ["meal", "item"].values();
  const portion = { amount: 250, unit: "ml" } as const;
  saveFood(diary, entry, portion, () => ids.next().value ?? "");
  const reopened = await open();
  expect(reopened.listMeals(entry.day)).toMatchObject([
    {
      localDay: entry.day,
      occurredAt: entry.occurredAt,
      utcOffsetMinutes: -300,
      items: [
        {
          food: { id: product.id, release: product.release },
          portion,
          nutrients: { kcal: 102.5, proteinG: 0, availableCarbohydratesG: null },
        },
      ],
    },
  ]);
});

// GS1 General Specifications 26.0, figures 5-15 through 5-18.
it.each([
  ["01234558", "012345000058"],
  ["04567840", "045670000080"],
  ["03456703", "034000005673"],
  ["09847531", "098400000751"],
  ["01234559", null],
  ["12345678", null],
])("expands a camera-identified UPC-E %s", (code, expected) => {
  expect(expandUpcE(code)).toBe(expected);
});

it("falls back to a cached UPC-E product that was previously entered verbatim", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  const literal = { ...product, barcode: "01234558" };
  cache.save([literal], 10, []);
  await expect(
    lookupPackagedFood({
      ...barcodeLookupOrder(literal.barcode, "camera-upc-e"),
      cache,
      keep: () => [],
      origin: null,
      signal: new AbortController().signal,
    }),
  ).resolves.toEqual({ status: "found", products: [literal], cached: true });
});

it("keeps a camera-identified EAN-8 separate from an ambiguous UPC-E alias", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  // Both the printed EAN-8 and its possible UPC-E expansion have valid check digits.
  const printed = "01234558";
  const expanded = { ...product, barcode: "012345000058" };
  cache.save([expanded], Date.now(), []);
  const request = vi.fn(async (url: string) =>
    url.endsWith(expanded.barcode)
      ? jsonResponse({ status: "found", products: [expanded] }, 200)
      : jsonResponse({ status: "not-found" }, 404),
  );
  const lookup = {
    ...barcodeLookupOrder(printed, "camera"),
    keep: () => [],
    signal: new AbortController().signal,
    request,
  };

  await expect(
    lookupPackagedFood({ ...lookup, origin: "https://example.test", cache: null }),
  ).resolves.toEqual({ status: "not-found" });
  expect(request.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual([printed]);
  await expect(lookupPackagedFood({ ...lookup, origin: null, cache })).resolves.toEqual({
    status: "unavailable",
  });
  const direct = { ...product, id: { ...product.id, sourceId: "ean-8" }, barcode: printed };
  cache.save([direct], Date.now(), []);
  await expect(lookupPackagedFood({ ...lookup, origin: null, cache })).resolves.toEqual({
    status: "found",
    products: [direct],
    cached: true,
  });
});

it("uses the printed code first for manual entry and finds an expanded UPC-E online or offline", async () => {
  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  const printed = "01234558";
  const expanded = { ...product, barcode: "012345000058" };
  const request = vi.fn(async (url: string) =>
    url.endsWith(expanded.barcode)
      ? jsonResponse({ status: "found", products: [expanded] }, 200)
      : jsonResponse({ status: "not-found" }, 404),
  );
  const lookup = {
    ...barcodeLookupOrder(printed, "manual"),
    cache,
    keep: () => [],
    signal: new AbortController().signal,
    request,
  };
  await expect(lookupPackagedFood({ ...lookup, origin: "https://example.test" })).resolves.toEqual({
    status: "found",
    products: [expanded],
    cached: false,
  });
  expect(request.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual([
    printed,
    expanded.barcode,
  ]);
  await expect(lookupPackagedFood({ ...lookup, origin: null })).resolves.toEqual({
    status: "found",
    products: [expanded],
    cached: true,
  });
  const direct = { ...product, id: { ...product.id, sourceId: "ean-8" }, barcode: printed };
  cache.save([direct], Date.now(), []);
  await expect(lookupPackagedFood({ ...lookup, origin: null })).resolves.toEqual({
    status: "found",
    products: [direct],
    cached: true,
  });
});

it("reports that an expanded-code lookup is rate-limited after a printed-code miss", async () => {
  const printed = "01234558";
  const request = async (url: string) =>
    url.endsWith(printed)
      ? jsonResponse({ status: "not-found" }, 404)
      : jsonResponse({ status: "rate-limited" }, 429);
  await expect(
    lookupPackagedFood({
      ...barcodeLookupOrder(printed, "manual"),
      origin: "https://example.test",
      cache: null,
      keep: () => [],
      signal: new AbortController().signal,
      request,
    }),
  ).resolves.toEqual({ status: "rate-limited" });
});

it.each([false, true])(
  "shares one deadline across the printed and expanded code requests (cached: %s)",
  async (hasCache) => {
    vi.useFakeTimers();
    using db = new DatabaseSync(":memory:");
    const cache = openPackagedFoodCache(testConnection(db));
    const printed = "01234558";
    const expanded = { ...product, barcode: "012345000058" };
    if (hasCache) cache.save([expanded], 0, []);

    const alternateCancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: alternateCancelled });
    const request = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith(printed)) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        return jsonResponse({ status: "not-found" }, 404);
      }
      return jsonStream(body);
    });
    const onResult = vi.fn();
    void lookupPackagedFood({
      ...barcodeLookupOrder(printed, "manual"),
      origin: "https://example.test",
      cache,
      keep: () => [],
      signal: new AbortController().signal,
      now: () => 8 * 86400000,
      request,
    }).then(onResult);

    await vi.advanceTimersByTimeAsync(4999);
    expect(request).toHaveBeenCalledTimes(2);
    expect(onResult).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onResult).toHaveBeenCalledWith(
      hasCache
        ? { status: "found", products: [expanded], cached: true }
        : { status: "unavailable" },
    );
    expect(alternateCancelled).toHaveBeenCalledOnce();
  },
);

it("offers the last captured favorite after the disposable catalog cache is lost", async () => {
  using privateDb = new DatabaseSync(":memory:");
  using cacheDb = new DatabaseSync(":memory:");
  const options = {
    connection: testConnection(privateDb),
    async backupBeforeMigration() {
      throw new Error("The test diary is blank or current");
    },
  };
  const diary = await openDiary(options);
  const today = "2026-11-27";
  const prior = foodForPackagedProduct(product);
  const latest = {
    ...prior,
    name: "Last logged carrot juice",
    release: "captured-later",
    nutrition: {
      ...prior.nutrition,
      nutrients: { ...prior.nutrition.nutrients, kcal: 47.5 },
    },
  };
  const olderFavorite = { ...prior, id: { ...prior.id, sourceId: "older-favorite" } };
  const unrelated = { ...prior, id: { ...prior.id, sourceId: "not-a-favorite" } };
  for (const [id, localDay, hour, food] of [
    ["first", today, 10, prior],
    ["later", today, 12, latest],
    ["outside-window", "2026-10-28", 12, olderFavorite],
    ["another-product", today, 14, unrelated],
  ] as const) {
    diary.saveMeal({
      id,
      localDay,
      occurredAt: Date.parse(`${localDay}T${hour}:00:00Z`),
      items: [createDiaryItem(`item-${id}`, food, { amount: 150, unit: "ml" })],
    });
  }
  for (const id of [latest.id, olderFavorite.id]) diary.setFavorite(id, true);
  const before = diary.exportPrivateArchive();
  const reopened = await openDiary(options);
  const cache = openPackagedFoodCache(testConnection(cacheDb));
  const args = {
    ids: reopened.listFavorites(),
    localFoods: [],
    catalog: null,
    cache,
    language: "en" as const,
    accessedAt: 100,
    recentDiary: { diary: reopened, today },
  };
  const key = foodKey(latest.id);
  const fromCapturedMeal = await resolveFavoriteFoods(args);
  expect(fromCapturedMeal.byId).toEqual(new Map([[key, latest]]));
  expect(fromCapturedMeal.fromDiary).toEqual(new Set([key]));
  expect(fromCapturedMeal.packagedCacheFailed).toBe(false);
  expect(fromCapturedMeal.failedProviders).toEqual(new Set());
  expect(reopened.exportPrivateArchive()).toBe(before);
  expect(cache.findByIds([latest.id.sourceId], 100)).toEqual([]);

  const updated = { ...product, name: "Current cached carrot juice", release: "current-cache" };
  cache.save([updated], 100, []);
  const fromCache = await resolveFavoriteFoods(args);
  expect(fromCache.byId.get(key)).toEqual(foodForPackagedProduct(updated));
  expect(fromCache.fromDiary).toEqual(new Set());
});

it("can use a favorite from a readable diary day when another day and the cache fail", async () => {
  const food = foodForPackagedProduct(product);
  const fromDiary = {
    diary: {
      listMeals(day: string) {
        if (day === "2026-11-29") throw new Error("Unreadable synthetic day");
        return day === "2026-11-27"
          ? [
              {
                id: "meal",
                localDay: day,
                occurredAt: 0,
                items: [createDiaryItem("item", food, { amount: 100, unit: "ml" })],
              },
            ]
          : [];
      },
    },
    today: "2026-11-27",
  };
  const resolved = await resolveFavoriteFoods({
    ids: [food.id, { provider: "open-food-facts", sourceId: "missing" }],
    localFoods: [],
    catalog: null,
    cache: {
      findByIds() {
        throw new Error("Unreadable synthetic cache");
      },
    },
    language: "de",
    accessedAt: 100,
    recentDiary: fromDiary,
  });
  expect(resolved.byId.get(foodKey(food.id))).toEqual(food);
  expect(resolved.fromDiary).toEqual(new Set([foodKey(food.id)]));
  expect(resolved.packagedCacheFailed).toBe(true);
  expect(resolved.failedProviders.has("open-food-facts")).toBe(true);
});

it("chooses the latest occurrence when the favorite crosses the date line", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openDiary({
    connection: testConnection(db),
    async backupBeforeMigration() {
      throw new Error("The test diary is blank");
    },
  });
  const today = "2026-11-27";
  const tokyo = foodForPackagedProduct(product);
  const honolulu = {
    ...tokyo,
    release: "later-across-date-line",
    nutrition: { ...tokyo.nutrition, nutrients: { ...tokyo.nutrition.nutrients, kcal: 65.5 } },
  };
  const records = [
    {
      city: "tokyo",
      localDay: "2026-11-28",
      occurredAt: Date.parse("2026-11-28T01:00:00+09:00"),
      utcOffsetMinutes: 540,
      food: tokyo,
    },
    {
      city: "honolulu",
      localDay: today,
      occurredAt: Date.parse("2026-11-27T14:00:00-10:00"),
      utcOffsetMinutes: -600,
      food: honolulu,
    },
  ];
  for (const { city, food, ...timing } of records) {
    diary.saveMeal({
      id: city,
      ...timing,
      items: [createDiaryItem(`item-${city}`, food, { amount: 100, unit: "ml" })],
    });
  }
  diary.setFavorite(product.id, true);
  const result = await resolveFavoriteFoods({
    ids: diary.listFavorites(),
    localFoods: [],
    catalog: null,
    cache: null,
    language: "en",
    accessedAt: 100,
    recentDiary: { diary, today },
  });
  expect(result.byId.get(foodKey(product.id))).toEqual(honolulu);
});

it("keeps a cache miss distinct from an unreadable diary day so the favorite can be removed", async () => {
  const result = await resolveFavoriteFoods({
    ids: [product.id],
    localFoods: [],
    catalog: null,
    cache: { findByIds: () => [] },
    language: "en",
    accessedAt: 100,
    recentDiary: {
      today: "2026-11-27",
      diary: {
        listMeals(day: string) {
          if (day === "2026-11-26") throw new Error("Unreadable synthetic diary day");
          return [];
        },
      },
    },
  });
  expect(result.byId.has(foodKey(product.id))).toBe(false);
  expect(result.packagedCacheFailed).toBe(false);
  expect(result.failedProviders.has("open-food-facts")).toBe(false);
});

it("offers local search during a catalog rate limit and can retry the original barcode", async () => {
  expect(barcodeNotice("rate-limited", strings.en)).toEqual({
    text: "Too many product lookups. Try again in a moment.",
    canSearch: true,
  });
  expect(barcodeNotice("rate-limited", strings.de)).toEqual({
    text: strings.de.barcodeRateLimited,
    canSearch: true,
  });
  expect(barcodeNotice("invalid", strings.en).canSearch).toBe(false);
  expect(barcodeNotice("not-found", strings.en).text).toBe(strings.en.barcodeNotFound);
  expect(barcodeNotice("unavailable", strings.en).text).toBe(strings.en.barcodeUnavailable);

  using db = new DatabaseSync(":memory:");
  const cache = openPackagedFoodCache(testConnection(db));
  let limited = true;
  const request = vi.fn(async () =>
    limited
      ? new Response(JSON.stringify({ status: "rate-limited" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "60" },
        })
      : jsonResponse({ status: "found", products: [product] }, 200),
  );
  const input = {
    code: product.barcode,
    origin: "https://example.test",
    cache,
    keep: () => [],
    now: () => 100,
    signal: new AbortController().signal,
    request,
  };
  await expect(lookupPackagedFood(input)).resolves.toEqual({ status: "rate-limited" });
  expect(cache.lookupBarcode(product.barcode, 100)).toEqual([]);
  limited = false;
  await expect(lookupPackagedFood(input)).resolves.toEqual({
    status: "found",
    products: [product],
    cached: false,
  });
  expect(request).toHaveBeenCalledTimes(2);
});
