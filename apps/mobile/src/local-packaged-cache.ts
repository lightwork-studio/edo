import { openPackagedFoodCache } from "@edo/storage";
import { Paths } from "expo-file-system";
import { openDatabaseAsync } from "expo-sqlite";
import { connectionFor } from "./local-sqlite";

let initialOpen = true;

export async function openLocalPackagedCache() {
  if (initialOpen) {
    initialOpen = false;
    throw new Error("Synthetic first cache open failure");
  }
  await new Promise((resolve) => setTimeout(resolve, 8000));
  const db = await openDatabaseAsync(
    "edo-packaged-foods.db",
    { useNewConnection: true },
    Paths.cache.uri,
  );
  try {
    const cache = openPackagedFoodCache(connectionFor(db));
    const products = [
      {
        sourceId: "fixture-cache-apfelkorn",
        barcode: "034000470693",
        name: "Fixture Apfelkorn drink",
        kcal: 41,
      },
      {
        sourceId: "fixture-cache-tomato-juice",
        barcode: "3017620422003",
        name: "Fixture Tomato juice",
        kcal: 20,
      },
    ] as const;
    cache.save(
      products.map(({ sourceId, barcode, name, kcal }) => ({
        id: { provider: "open-food-facts", sourceId },
        barcode,
        name,
        alternateName: null,
        release: "native-cache-query-fixture",
        preparation: "as-sold",
        nutrition: {
          basis: "per-100-ml",
          nutrients: { kcal, proteinG: 0, availableCarbohydratesG: 0, fatG: 0, fiberG: 0 },
        },
      })),
      Date.now(),
      products.map(({ sourceId }) => sourceId),
    );
    const oncePerQuery = new Set(["apfelkorn", "tomato juice"]);
    return {
      cache: {
        ...cache,
        search(query: string, accessedAt: number) {
          if (oncePerQuery.delete(query.trim().toLowerCase()))
            throw new Error("Synthetic SQLite name query failure");
          return cache.search(query, accessedAt);
        },
      },
      close: () => db.closeAsync(),
    };
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}
