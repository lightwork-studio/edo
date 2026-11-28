import { createDiaryItem, type Food } from "@edo/core";
import type { DiaryMeal } from "@edo/storage";
import { expect, it } from "vitest";
import { recentDiaryFoods } from "../src/recent-foods.ts";

function food(provider: Food["id"]["provider"], sourceId: string, name: string): Food {
  return {
    id: { provider, sourceId },
    name,
    release: null,
    preparation: "prepared",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 24, proteinG: 1, availableCarbohydratesG: 3, fatG: 1, fiberG: null },
    },
  };
}

function meal(
  day: string,
  occurredAt: number,
  foods: readonly Food[],
  utcOffsetMinutes = 0,
): DiaryMeal {
  return {
    id: `meal-${occurredAt}`,
    localDay: day,
    occurredAt,
    utcOffsetMinutes,
    items: foods.map((food, index) =>
      createDiaryItem(`item-${occurredAt}-${index}`, food, { amount: 50, unit: "g" }),
    ),
  };
}

it("orders real diary snapshots by capture time and deduplicates only the same source", () => {
  const laterDay = meal(
    "2026-11-30",
    Date.parse("2026-11-30T00:10:00+14:00"),
    [food("bls", "shared-id", "Earlier product name"), food("local", "travel", "Meal abroad")],
    840,
  );
  const currentDay = meal(
    "2026-11-28",
    Date.parse("2026-11-28T23:00:00-12:00"),
    [food("bls", "shared-id", "Latest stored product name")],
    -720,
  );
  const otherSource = meal("2026-11-27", Date.parse("2026-11-27T13:00:00Z"), [
    food("local", "shared-id", "My food"),
  ]);
  const tooOld = meal("2026-11-14", Date.parse("2026-11-14T15:00:00Z"), [
    food("local", "old-id", "Older meal"),
  ]);
  const meals = [laterDay, currentDay, otherSource, tooOld];

  const recent = recentDiaryFoods(
    { listMeals: (day) => meals.filter(({ localDay }) => day === localDay) },
    "2026-11-28",
  );

  expect(recent.map(({ name }) => name)).toEqual([
    "Latest stored product name",
    "Meal abroad",
    "My food",
  ]);
});

it("bounds the list to the thirty latest distinct foods", () => {
  const meals = Array.from({ length: 35 }, (_, index) =>
    meal("2026-11-28", index + 1, [food("local", `food-${index}`, `Food ${index}`)]),
  );

  const recent = recentDiaryFoods(
    { listMeals: (day) => (day === "2026-11-28" ? meals : []) },
    "2026-11-28",
  );

  expect(recent).toHaveLength(30);
  expect(recent[0]?.name).toBe("Food 34");
  expect(recent.at(-1)?.name).toBe("Food 5");
});
