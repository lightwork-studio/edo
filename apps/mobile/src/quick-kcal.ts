import {
  type DiaryItem,
  type Food,
  type Portion,
  quickKcalRelease,
  quickKcalSourceId,
} from "@edo/core";
import type { DiaryStore } from "@edo/storage";

export const quickKcalPortion = { amount: 1, unit: "portion" } as const satisfies Portion;

export function quickKcalFood(name: string, kcal: number): Food {
  return {
    id: { provider: "local", sourceId: quickKcalSourceId },
    name,
    release: quickKcalRelease,
    preparation: "unknown",
    nutrition: {
      basis: "per-portion",
      nutrients: { kcal, proteinG: null, availableCarbohydratesG: null, fatG: null, fiberG: null },
    },
  };
}

export function isQuickKcalItem({ food, portion, nutrients }: DiaryItem): boolean {
  const { basis, nutrients: source } = food.nutrition;
  return (
    food.id.provider === "local" &&
    food.id.sourceId === quickKcalSourceId &&
    food.release === quickKcalRelease &&
    basis === "per-portion" &&
    portion.unit === "portion" &&
    portion.amount === 1 &&
    source.kcal !== null &&
    source.kcal === nutrients.kcal &&
    source.proteinG === null &&
    source.availableCarbohydratesG === null &&
    source.fatG === null &&
    source.fiberG === null &&
    nutrients.proteinG === null &&
    nutrients.availableCarbohydratesG === null &&
    nutrients.fatG === null &&
    nutrients.fiberG === null
  );
}

export function editQuickKcal(
  diary: Pick<DiaryStore, "getMeal" | "saveMeal">,
  entry: { day: string; mealId: string; itemId: string },
  kcal: number,
): void {
  const meal = diary.getMeal(entry.mealId);
  const item = meal?.items.find(({ id }) => id === entry.itemId);
  if (!meal || meal.localDay !== entry.day || !item || !isQuickKcalItem(item)) {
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
  const updated = { ...item, food, nutrients: { ...item.nutrients, kcal } };
  diary.saveMeal({
    ...meal,
    items: meal.items.map((entry) => (entry.id === item.id ? updated : entry)),
  });
}
