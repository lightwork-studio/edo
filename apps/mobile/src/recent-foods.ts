import type { Food } from "@edo/core";
import type { DiaryStore } from "@edo/storage";
import { addDays } from "./diary-view.ts";
import { foodKey } from "./favorite-foods.ts";

export function recentDiaryFoods(diary: Pick<DiaryStore, "listMeals">, today: string): Food[] {
  const latest = new Map<string, { food: Food; occurredAt: number }>();
  // Recent entries can be dated up to two days ahead after a time-zone change.
  for (let offset = 2; offset > -14; offset -= 1) {
    for (const { items, occurredAt } of diary.listMeals(addDays(today, offset))) {
      for (const { food } of items) {
        const key = foodKey(food.id);
        const previous = latest.get(key);
        if (!previous || occurredAt > previous.occurredAt) {
          latest.set(key, { food, occurredAt });
        }
      }
    }
  }
  return [...latest.values()]
    .sort((left, right) => right.occurredAt - left.occurredAt)
    .slice(0, 30)
    .map(({ food }) => food);
}
