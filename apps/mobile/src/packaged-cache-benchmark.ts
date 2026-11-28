import type { PackagedFood } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import type { SQLiteDatabase } from "expo-sqlite";

const itemCount = 12_000;
const byteBudget = 4 * 1024 * 1024;

function product(
  sourceId: string,
  name: string,
  alternateName: string,
  barcode: string,
): PackagedFood {
  return {
    id: { provider: "open-food-facts", sourceId },
    name,
    alternateName,
    barcode,
    release: "synthetic-native-benchmark",
    preparation: "as-sold",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 120, proteinG: 3, availableCarbohydratesG: 18, fatG: 4, fiberG: 2 },
    },
  };
}

export const favoriteProduct = product(
  "benchmark-favorite",
  "Fixture favorite oats",
  "Test Favorit Hafer",
  "034000470693",
);
export const recentProduct = product(
  "benchmark-recent",
  "Fixture recent soup",
  "Test Zuletzt Suppe",
  "5901234123457",
);
const retained = [favoriteProduct.id.sourceId, recentProduct.id.sourceId];

function barcodeFor(index: number) {
  const digits = `290000${String(index).padStart(6, "0")}`;
  const sum = [...digits].reduce(
    (value, digit, position) => value + Number(digit) * (position % 2 ? 3 : 1),
    0,
  );
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

const names = [
  ["oat cereal with toasted grains, dried apples and cinnamon", "Hafer Muesli mit Apfel und Zimt"],
  [
    "berry cereal with wheat flakes, strawberries and raspberries",
    "Beeren Muesli mit Weizen und Erdbeeren",
  ],
  [
    "whole grain bread with malted rye and roasted sunflower seeds",
    "Vollkorn Brot mit Roggen und Sonnenblumenkernen",
  ],
  [
    "tomato soup with basil, roasted onion and sweet red peppers",
    "Tomaten Suppe mit Basilikum, Zwiebel und Paprika",
  ],
] as const;

export function measurePackagedCache(cache: PackagedFoodCache, db: SQLiteDatabase) {
  const start = Date.now() - itemCount;
  cache.save([favoriteProduct, recentProduct], start - 1, retained);
  for (let offset = 0; offset < itemCount; offset += 400) {
    const batch = Array.from({ length: 400 }, (_, position) => {
      const index = offset + position;
      const [name, alternate] = names[index % names.length] ?? names[0];
      return product(
        `benchmark-${index}`,
        `Fixture ${name}, family size, source label variant and regional serving information ${index}`,
        `Test ${alternate}, Familienpackung mit Angaben zur Portionsgröße und regionalen Rezeptur ${index}`,
        barcodeFor(index),
      );
    });
    cache.save(batch, start + offset, retained);
  }

  const present = new Set(
    cache
      .findByIds([...retained, "benchmark-0", `benchmark-${itemCount - 1}`], Date.now())
      .map(({ product }) => product.id.sourceId),
  );
  if (
    !retained.every((id) => present.has(id)) ||
    present.has("benchmark-0") ||
    !present.has(`benchmark-${itemCount - 1}`)
  ) {
    throw new Error("Retained products or least-recently-used eviction failed");
  }
  const stats = db.getFirstSync<{ rows: number; payloadBytes: number; ordinaryBytes: number }>(
    `SELECT count(*) AS rows, sum(length(cast(payload AS BLOB))) AS payloadBytes,
     sum(CASE WHEN source_id NOT IN (?, ?) THEN length(cast(payload AS BLOB)) ELSE 0 END) AS ordinaryBytes
     FROM packaged_food`,
    ...retained,
  );
  if (!stats || stats.ordinaryBytes > byteBudget || stats.ordinaryBytes < byteBudget * 0.9) {
    throw new Error(`Expected a saturated cache budget, got ${JSON.stringify(stats)}`);
  }
  const pageCount = db.getFirstSync<{ page_count: number }>("PRAGMA page_count")?.page_count;
  const pageSize = db.getFirstSync<{ page_size: number }>("PRAGMA page_size")?.page_size;
  const freePages = db.getFirstSync<{ freelist_count: number }>(
    "PRAGMA freelist_count",
  )?.freelist_count;
  if (pageCount === undefined || pageSize === undefined || freePages === undefined) {
    throw new Error("Could not read the native SQLite footprint");
  }

  const queries = ["oat", "berry", "brot", "suppe", "hafer", "paprika"];
  const timings = Array.from({ length: 60 }, (_, index) => {
    const query = queries[index % queries.length] ?? "oat";
    const began = performance.now();
    const found = cache.search(query, Date.now());
    if (found.length === 0) throw new Error(`No records for benchmark query ${query}`);
    return performance.now() - began;
  }).sort((left, right) => left - right);
  console.warn(
    `EDO_CACHE_BENCHMARK ${JSON.stringify({
      seeded: itemCount + retained.length,
      ...stats,
      allocatedBytes: pageCount * pageSize,
      livePageBytes: (pageCount - freePages) * pageSize,
      retained,
      searchSamples: timings.length,
      searchP50Ms: timings[29],
      searchP95Ms: timings[56],
    })}`,
  );
}
