import { type FoodNutrition, nutritionForPortion } from "@edo/core";
import { expect, test } from "vitest";
import { readAmount } from "../src/diary-view";
import { foodPortionShortcuts } from "../src/food-portion-shortcuts";
import { strings } from "../src/strings";

const yogurt: FoodNutrition = {
  basis: "per-100-g",
  portionSize: { amount: 150, unit: "g" },
  gramsPerMilliliter: 1.25,
  nutrients: {
    kcal: 100,
    proteinG: 5,
    availableCarbohydratesG: 9,
    fatG: 5,
    fiberG: null,
  },
};

test("offers serving fractions in each accurately convertible unit and captures the same nutrition", () => {
  for (const [unit, expected] of [
    ["g", [37.5, 75, 112.5, 150]],
    ["ml", [30, 60, 90, 120]],
    ["portion", [0.25, 0.5, 0.75, 1]],
  ] as const) {
    const shortcuts = foodPortionShortcuts(yogurt, unit, "en-US", strings.en);
    expect(shortcuts.map(({ label }) => label)).toEqual([
      "¼ portion",
      "½ portion",
      "¾ portion",
      "1 portion",
    ]);
    expect(shortcuts.map(({ input }) => readAmount(input))).toEqual(expected);
    expect(
      shortcuts.map(({ amount }) => nutritionForPortion(yogurt, { amount, unit }).kcal),
    ).toEqual([37.5, 75, 112.5, 150]);
  }
});

test("localizes the amount and speaks the selected measurement for a fraction", () => {
  const [quarter] = foodPortionShortcuts(yogurt, "g", "de-DE", strings.de);
  expect(quarter).toEqual({
    amount: 37.5,
    input: "37,5",
    label: "¼ Portion",
    spoken: "0,25 Portionen · 37,5 g",
  });
});

test("uses fractions with an unweighed recipe and keeps gram shortcuts when no serving is known", () => {
  const recipe: FoodNutrition = {
    basis: "per-portion",
    nutrients: { ...yogurt.nutrients, kcal: 14.5 },
  };
  const shortcuts = foodPortionShortcuts(recipe, "portion", "de-DE", strings.de);
  expect(shortcuts.map(({ input }) => input)).toEqual(["0,25", "0,5", "0,75", "1"]);
  const threeQuarters = shortcuts[2];
  expect(threeQuarters?.spoken).toBe("0,75 Portionen");
  if (!threeQuarters) throw new Error("Expected a three-quarter serving");
  expect(nutritionForPortion(recipe, { amount: threeQuarters.amount, unit: "portion" }).kcal).toBe(
    10.875,
  );

  const catalog: FoodNutrition = { basis: "per-100-g", nutrients: yogurt.nutrients };
  expect(foodPortionShortcuts(catalog, "g", "en-US", strings.en).map(({ label }) => label)).toEqual(
    ["50 g", "100 g", "150 g", "250 g"],
  );
  expect(foodPortionShortcuts(catalog, "portion", "en-US", strings.en)).toEqual([]);
});

test("uses ordinary measurements when the declared serving exceeds the editable amount range", () => {
  const oversized: FoodNutrition = {
    ...yogurt,
    portionSize: { amount: Number.MAX_SAFE_INTEGER * 2, unit: "g" },
  };
  expect(
    foodPortionShortcuts(oversized, "g", "en-US", strings.en).map(({ amount }) => amount),
  ).toEqual([50, 100, 150, 250]);
});
