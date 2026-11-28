import { createDiaryItem, type Food, type Portion, quickKcalSourceId } from "@edo/core";
import type { DiaryStore } from "@edo/storage";

export const quickKcalPortion = { amount: 1, unit: "portion" } as const satisfies Portion;

export function quickKcalFood(name: string, kcal: number): Food {
  return {
    id: { provider: "local", sourceId: quickKcalSourceId },
    name,
    release: null,
    preparation: "unknown",
    nutrition: {
      basis: "per-portion",
      nutrients: { kcal, proteinG: null, availableCarbohydratesG: null, fatG: null, fiberG: null },
    },
  };
}

export function isQuickKcalFood(food: Food): boolean {
  return food.id.provider === "local" && food.id.sourceId === quickKcalSourceId;
}

export function editQuickKcal(
  diary: Pick<DiaryStore, "getMeal" | "saveMeal">,
  entry: { day: string; mealId: string; itemId: string },
  kcal: number,
): void {
  const meal = diary.getMeal(entry.mealId);
  const item = meal?.items.find(({ id }) => id === entry.itemId);
  if (!meal || meal.localDay !== entry.day || !item || !isQuickKcalFood(item.food)) {
    throw new Error("Calorie entry is missing");
  }
  if (item.nutrients.kcal === kcal) return;
  const food = {
    ...item.food,
    nutrition: {
      ...item.food.nutrition,
      nutrients: { ...item.food.nutrition.nutrients, kcal },
    },
  };
  const updated = createDiaryItem(item.id, food, quickKcalPortion);
  diary.saveMeal({
    ...meal,
    items: meal.items.map((entry) => (entry.id === item.id ? updated : entry)),
  });
}
