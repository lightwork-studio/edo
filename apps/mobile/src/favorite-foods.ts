import { type CatalogDatabase, findBlsFoods } from "@edo/catalog-import/bls-search";
import type { Food, FoodId } from "@edo/core";
import type { DiaryStore, PackagedFoodCache } from "@edo/storage";
import { foodForPackagedProduct, recentPackagedDays } from "./barcode";
import type { Language } from "./strings";
import { findPilotUsdaFood } from "./usda-fallback";

export function foodKey(id: FoodId): string {
  return `${id.provider}:${id.sourceId}`;
}

type RecentDiary = { diary: Pick<DiaryStore, "listMeals">; today: string };

function addRecentPackagedFavorites(
  { diary, today }: RecentDiary,
  sourceIds: readonly string[],
  byId: Map<string, Food>,
  fromDiary: Set<string>,
): void {
  const missing = new Set(
    sourceIds.filter((id) => !byId.has(foodKey({ provider: "open-food-facts", sourceId: id }))),
  );
  if (!missing.size) return;
  const latest = new Map<string, { food: Food; occurredAt: number }>();
  // A later local date can precede an older one in real time after travel.
  for (const day of recentPackagedDays(today)) {
    try {
      for (const { items, occurredAt } of diary.listMeals(day)) {
        for (const { food } of items) {
          const { provider, sourceId } = food.id;
          if (provider !== "open-food-facts" || !missing.has(sourceId)) continue;
          const previous = latest.get(sourceId);
          if (!previous || occurredAt > previous.occurredAt)
            latest.set(sourceId, { food, occurredAt });
        }
      }
    } catch {
      // An unreadable day leaves the other saved days and the catalog cache available.
    }
  }
  for (const { food } of latest.values()) {
    const key = foodKey(food.id);
    byId.set(key, food);
    fromDiary.add(key);
  }
}

interface ResolvedFavoriteFoods {
  byId: ReadonlyMap<string, Food>;
  fromDiary: ReadonlySet<string>;
  packagedCacheFailed: boolean;
  failedProviders: ReadonlySet<FoodId["provider"]>;
}

export async function resolveFavoriteFoods({
  ids,
  localFoods,
  catalog,
  cache,
  language,
  accessedAt,
  recentDiary,
  onWhileBlsLoads,
}: {
  ids: readonly FoodId[];
  localFoods: readonly Food[];
  catalog: CatalogDatabase | null;
  cache: Pick<PackagedFoodCache, "findByIds"> | null;
  language: Language;
  accessedAt: number;
  recentDiary?: RecentDiary;
  onWhileBlsLoads?: (available: ResolvedFavoriteFoods) => void;
}): Promise<ResolvedFavoriteFoods> {
  const byId = new Map(localFoods.map((food) => [foodKey(food.id), food]));
  for (const id of ids) {
    if (id.provider !== "usda") continue;
    const food = findPilotUsdaFood(id.sourceId);
    if (food) byId.set(foodKey(id), food);
  }
  const fromDiary = new Set<string>();
  const failedProviders = new Set<FoodId["provider"]>();
  let packagedCacheFailed = false;
  const offIds = ids
    .filter(({ provider }) => provider === "open-food-facts")
    .map(({ sourceId }) => sourceId);
  try {
    const cached = offIds.length ? cache?.findByIds(offIds, accessedAt) : undefined;
    for (const { product } of cached ?? []) {
      const food = foodForPackagedProduct(product);
      byId.set(foodKey(food.id), food);
    }
  } catch {
    packagedCacheFailed = true;
    failedProviders.add("open-food-facts");
  }
  if (recentDiary) addRecentPackagedFavorites(recentDiary, offIds, byId, fromDiary);
  const available = { byId, fromDiary, packagedCacheFailed, failedProviders };
  if (!catalog) return available;
  const blsIds = ids.filter(({ provider }) => provider === "bls").map(({ sourceId }) => sourceId);
  if (blsIds.length === 0) return available;
  onWhileBlsLoads?.(available);
  try {
    const foods = await findBlsFoods(catalog, blsIds, language);
    const resolved = new Map(byId);
    for (const food of foods) resolved.set(foodKey(food.id), food);
    return { ...available, byId: resolved };
  } catch {
    return { ...available, failedProviders: new Set([...failedProviders, "bls"]) };
  }
}
