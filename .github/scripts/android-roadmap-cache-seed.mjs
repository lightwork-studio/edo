import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { openPackagedFoodCache } from "../../packages/storage/src/packaged-food-cache.ts";

const destination = process.argv[2];
assert(destination && !existsSync(destination), "Provide a new path for the fixture database");

const logged = {
  sourceId: "offline-roadmap-oat-drink",
  barcode: "0200000000011",
  name: "Fixture oat drink",
  basis: "per-100-ml",
  amount: "100 ml",
  kcal: 42,
};
const favorite = {
  sourceId: "offline-roadmap-cereal-bar",
  barcode: "2000000000022",
  name: "Fixture cereal bar",
  basis: "per-100-g",
  amount: "100 g",
  kcal: 57,
};
const unseen = "2000000000091";
const now = Date.now();

{
  using db = new DatabaseSync(destination);
  const cache = openPackagedFoodCache({
    exec: (sql) => db.exec(sql),
    run: (sql, ...values) => db.prepare(sql).run(...values),
    all: (sql, ...values) => db.prepare(sql).all(...values),
    get: (sql, ...values) => db.prepare(sql).get(...values),
  });

  for (const { sourceId, barcode, name, basis, kcal } of [logged, favorite]) {
    const product = {
      id: { provider: "open-food-facts", sourceId },
      barcode,
      name,
      alternateName: null,
      release: "synthetic-offline-roadmap",
      preparation: "as-sold",
      nutrition: {
        basis,
        nutrients: {
          kcal,
          proteinG: null,
          availableCarbohydratesG: null,
          fatG: null,
          fiberG: null,
        },
      },
    };
    cache.saveBarcodeCandidates(barcode, [product], now, []);
    assert.deepEqual(cache.lookupBarcode(barcode, now), [{ product, checkedAt: now }]);
  }
  assert.deepEqual(cache.lookupBarcode(unseen, now), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
}

console.log(JSON.stringify({ logged, favorite, unseen }, null, 2));
