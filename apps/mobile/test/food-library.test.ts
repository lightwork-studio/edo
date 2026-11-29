import type { Food } from "@edo/core";
import { expect, test } from "vitest";
import {
  libraryFoodReference,
  libraryFoodReferenceDisplay,
  matchLibraryName,
  orderLibraryFoods,
} from "../src/food-library.ts";
import { strings } from "../src/strings.ts";

const drink = {
  basis: "per-100-ml",
  nutrients: { kcal: 41, proteinG: 2, availableCarbohydratesG: 6, fatG: 1, fiberG: null },
} as const;

test("matches accent-insensitive library names with search terms in any order", () => {
  const matches = matchLibraryName("  MUS apfel ", "de-DE");

  expect(matches?.("Äpfelmus selbstgemacht")).toBe(true);
  expect(matches?.("Müsli mit Apfel")).toBe(true);
  expect(matches?.("Apfelsaft")).toBe(false);
  expect(matches?.("Müsli")).toBe(false);
});

test("keeps the complete library visible without a search term", () => {
  expect(matchLibraryName("  \t\n ", "en-US")).toBeUndefined();
});

test("matches German sharp s and its uppercase expansion", () => {
  expect(matchLibraryName("WEISSBROT", "de-DE")?.("Weißbrot")).toBe(true);
  expect(matchLibraryName("weiß", "de-DE")?.("WEISSBROT")).toBe(true);
});

test("shows energy for the saved measurement and keeps unknown energy unknown", () => {
  const measure = { amount: 250, unit: "ml" } as const;

  expect(libraryFoodReference({ ...drink, portionSize: measure })).toEqual({
    measure,
    kcal: 103,
  });
  expect(
    libraryFoodReference({
      ...drink,
      portionSize: measure,
      nutrients: { ...drink.nutrients, kcal: null },
    }),
  ).toEqual({ measure, kcal: null });
});

test("rounds a displayed serving consistently with Food Detail at a floating-point midpoint", () => {
  const measure = { amount: 58, unit: "g" } as const;
  expect(
    libraryFoodReference({
      basis: "per-100-g",
      nutrients: { ...drink.nutrients, kcal: 25 },
      portionSize: measure,
    }),
  ).toEqual({ measure, kcal: 15 });
});

test("keeps the stored basis and energy for an incompatible historical measurement", () => {
  expect(libraryFoodReference({ ...drink, portionSize: { amount: 250, unit: "g" } })).toEqual({
    measure: null,
    kcal: 41,
  });
});

test("labels the same saved serving and scaled energy in English and German", () => {
  const nutrition = { ...drink, portionSize: { amount: 250.5, unit: "ml" } } as const;
  expect(libraryFoodReferenceDisplay(nutrition, "en-GB", strings.en)).toEqual({
    quantity: "250.5 ml",
    kcal: 103,
  });
  expect(libraryFoodReferenceDisplay(nutrition, "de-DE", strings.de)).toEqual({
    quantity: "250,5 ml",
    kcal: 103,
  });
});

test("labels the usable basis for old servings and retains unknown energy", () => {
  expect(
    libraryFoodReferenceDisplay(
      { ...drink, portionSize: { amount: 250, unit: "g" } },
      "de-DE",
      strings.de,
    ),
  ).toEqual({ quantity: "Pro 100 ml", kcal: 41 });
  expect(
    libraryFoodReferenceDisplay(
      {
        ...drink,
        portionSize: { amount: 250, unit: "ml" },
        nutrients: { ...drink.nutrients, kcal: null },
      },
      "en-GB",
      strings.en,
    ),
  ).toEqual({ quantity: "250 ml", kcal: null });
});

test("sorts by count with localized name ties and keeps name search applied", () => {
  function food(sourceId: string, name: string): Food {
    return {
      id: { provider: "local", sourceId },
      release: null,
      name,
      preparation: "as-sold",
      nutrition: drink,
    };
  }
  const apple = food("apple", "Äpfelmus");
  const breakfast = food("breakfast", "Müsli mit Apfel");
  const barley = food("barley", "Gerste");
  const drinks = [barley, breakfast, apple];
  const usage = new Map([
    ["breakfast", 3],
    ["apple", 1],
    ["barley", 1],
  ]);
  const match = matchLibraryName("apfel", "de-DE");

  expect(orderLibraryFoods(drinks, "de-DE", usage)).toEqual([breakfast, apple, barley]);
  expect(orderLibraryFoods(drinks, "de-DE", usage, match)).toEqual([breakfast, apple]);
  expect(orderLibraryFoods(drinks, "de-DE", null, match)).toEqual([apple, breakfast]);
  expect(drinks).toEqual([barley, breakfast, apple]);
});
