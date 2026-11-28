import type { PackagedFood } from "@edo/core";
import { openPackagedFoodCache } from "@edo/storage";
import { Paths } from "expo-file-system";
import { openDatabaseAsync } from "expo-sqlite";
import { connectionFor } from "./local-sqlite";

const fixtureOrigin = "https://edo-recent-fixture.invalid/";
const platformFetch = globalThis.fetch;
globalThis.fetch = (input, options) =>
  String(input).startsWith(fixtureOrigin)
    ? new Promise<Response>(() => {})
    : platformFetch(input, options);

const staleDrink: PackagedFood = {
  id: { provider: "open-food-facts", sourceId: "recent-drink-fixture" },
  name: "Stale cache drink",
  alternateName: null,
  barcode: "034000470693",
  release: "verification-fixture",
  preparation: "as-sold",
  nutrition: {
    basis: "per-100-ml",
    nutrients: { kcal: 99, proteinG: 2, availableCarbohydratesG: 6, fatG: 1, fiberG: null },
  },
};

export async function openLocalPackagedCache() {
  const db = await openDatabaseAsync(
    "edo-packaged-foods.db",
    { useNewConnection: true },
    Paths.cache.uri,
  );
  try {
    const cache = openPackagedFoodCache(connectionFor(db));
    cache.save([staleDrink], Date.now() - 90 * 86_400_000, [staleDrink.id.sourceId]);
    return { cache, close: () => db.closeAsync() };
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}
