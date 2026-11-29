import { openPackagedFoodCache } from "@edo/storage";
import { Paths } from "expo-file-system";
import { openDatabaseAsync } from "expo-sqlite";
import { connectionFor } from "./local-sqlite";

let firstOpen = true;

export async function openLocalPackagedCache() {
  if (firstOpen) {
    firstOpen = false;
    throw new Error("Synthetic packaged cache open failure");
  }
  await new Promise((resolve) => setTimeout(resolve, 8000));
  const db = await openDatabaseAsync(
    "edo-packaged-foods.db",
    { useNewConnection: true },
    Paths.cache.uri,
  );
  try {
    const cache = openPackagedFoodCache(connectionFor(db));
    const product = {
      id: { provider: "open-food-facts", sourceId: "fixture-cache-retry" },
      barcode: "034000470693",
      name: "Fixture Apfelkorn drink",
      alternateName: null,
      release: "native-cache-error-fixture",
      preparation: "as-sold",
      nutrition: {
        basis: "per-100-ml",
        nutrients: { kcal: 41, proteinG: 0, availableCarbohydratesG: 0, fatG: 0, fiberG: 0 },
      },
    } as const;
    cache.saveBarcodeCandidates(product.barcode, [product], Date.now(), [product.id.sourceId]);
    return { cache, close: () => db.closeAsync() };
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}
