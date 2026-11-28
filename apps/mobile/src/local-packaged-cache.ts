import { openPackagedFoodCache } from "@edo/storage";
import { File, Paths } from "expo-file-system";
import { openDatabaseAsync } from "expo-sqlite";
import { connectionFor } from "./local-sqlite";

export async function openLocalPackagedCache() {
  const db = await openDatabaseAsync(
    "edo-packaged-foods.db",
    { useNewConnection: true },
    Paths.cache.uri,
  );
  try {
    const cache = openPackagedFoodCache(connectionFor(db));
    const marker = new File(Paths.cache, "edo-native-optical-barcode-seeded");
    if (!marker.exists) {
      for (const [barcode, name, basis, kcal] of [
        ["2000000000008", "Camera fixture food", "per-100-g", 42],
      ] as const) {
        const product = {
          id: { provider: "open-food-facts", sourceId: `synthetic-${barcode}` },
          barcode,
          name,
          alternateName: null,
          release: "native-fixture",
          preparation: "as-sold",
          nutrition: {
            basis,
            nutrients: { kcal, proteinG: 0, availableCarbohydratesG: 0, fatG: 0, fiberG: 0 },
          },
        } as const;
        cache.saveBarcodeCandidates(barcode, [product], Date.now(), [product.id.sourceId]);
      }
      marker.create();
    }
    return { cache, close: () => db.closeAsync() };
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}
