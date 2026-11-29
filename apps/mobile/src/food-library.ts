import {
  type Food,
  type FoodNutrition,
  foodForRecipe,
  nutritionForPortion,
  roundNutritionForDisplay,
} from "@edo/core";
import type { MyFoodsStore, SavedFoodName } from "@edo/storage";
import { displayAmount } from "./diary-view";
import type { Strings } from "./strings";

const nutritionBases = {
  "per-100-g": "per100g",
  "per-100-ml": "per100ml",
  "per-portion": "perPortion",
} as const;

export function libraryFoodReference(nutrition: FoodNutrition) {
  const { portionSize } = nutrition;
  if (portionSize) {
    try {
      return {
        measure: portionSize,
        kcal: roundNutritionForDisplay(nutritionForPortion(nutrition, portionSize)).kcal,
      };
    } catch {
      // A saved reference can still be shown if the measured portion cannot be scaled.
    }
  }
  return { measure: null, kcal: roundNutritionForDisplay(nutrition.nutrients).kcal };
}

export function libraryFoodBasis(basis: FoodNutrition["basis"], t: Strings) {
  return t[nutritionBases[basis]];
}

export function libraryFoodReferenceDisplay(nutrition: FoodNutrition, locale: string, t: Strings) {
  const { kcal, measure } = libraryFoodReference(nutrition);
  const quantity = measure
    ? `${displayAmount(measure.amount, locale)} ${measure.unit}`
    : libraryFoodBasis(nutrition.basis, t);
  return { kcal, quantity };
}

export function libraryFoodSource(food: Food, t: Strings) {
  switch (food.id.provider) {
    case "bls":
      return t.bls;
    case "open-food-facts":
      return t.openFoodFactsCredit;
    case "local":
      return food.id.sourceId.startsWith("recipe:") ? t.searchRecipe : t.myFoods;
    case "usda":
      return "USDA";
  }
}

export function matchLibraryName(query: string, locale: string) {
  const fold = (text: string) =>
    text
      .toLocaleLowerCase(locale)
      .normalize("NFD")
      .replace(/\p{Mark}/gu, "")
      .replaceAll("ß", "ss");
  const trimmed = fold(query).trim();
  if (!trimmed) return undefined;
  const terms = trimmed.split(/\s+/u);
  return (name: string) => {
    const foldedName = fold(name);
    return terms.every((term) => foldedName.includes(term));
  };
}

export type FoodSearchScope = "all" | "recent" | "custom" | "recipes";

type SavedFoodSearchNames = SavedFoodName[] | "error" | null;

function readSearchNames(read: () => SavedFoodName[]): SavedFoodSearchNames {
  try {
    return read();
  } catch {
    return "error";
  }
}

export function readSavedFoodSearchNames(
  diary: Pick<MyFoodsStore, "listCustomFoodNames" | "listRecipeNames">,
  scope: FoodSearchScope | null,
  hasQuery: boolean,
) {
  const searchAll = scope === "all" && hasQuery;
  return {
    foods:
      searchAll || scope === "custom" ? readSearchNames(() => diary.listCustomFoodNames()) : null,
    recipes:
      searchAll || scope === "recipes" ? readSearchNames(() => diary.listRecipeNames()) : null,
  };
}

function readMatchingFoods(
  names: SavedFoodSearchNames,
  match: ReturnType<typeof matchLibraryName>,
  read: (ids: string[]) => Food[],
): { foods: Food[]; error: boolean } {
  if (names === "error") return { foods: [], error: true };
  if (names === null) return { foods: [], error: false };
  const matchingNames = match ? names.filter(({ name }) => match(name)) : names;
  try {
    const foods = read(matchingNames.map(({ id }) => id));
    return { foods: match ? foods.filter(({ name }) => match(name)) : foods, error: false };
  } catch {
    return { foods: [], error: true };
  }
}

export function searchSavedFoods(
  diary: Pick<MyFoodsStore, "listCustomFoods" | "listRecipes">,
  names: ReturnType<typeof readSavedFoodSearchNames>,
  query: string,
  locale: string,
) {
  const match = matchLibraryName(query, locale);
  if (!match && query.trim() !== "") {
    return { foods: [], recipes: [], customError: false, recipeError: false };
  }
  const foods = readMatchingFoods(names.foods, match, (ids) => diary.listCustomFoods(ids));
  const recipes = readMatchingFoods(names.recipes, match, (ids) =>
    diary.listRecipes(ids).map(foodForRecipe),
  );
  return {
    foods: foods.foods,
    recipes: recipes.foods,
    customError: foods.error,
    recipeError: recipes.error,
  };
}

export function orderLibraryFoods(
  foods: readonly Food[],
  locale: string,
  usage: ReadonlyMap<string, number> | null,
  match?: (name: string) => boolean,
): Food[] {
  const names = new Intl.Collator(locale);
  return foods
    .filter(({ name }) => !match || match(name))
    .sort((left, right) => {
      const difference = (usage?.get(right.id.sourceId) ?? 0) - (usage?.get(left.id.sourceId) ?? 0);
      return (
        difference ||
        names.compare(left.name, right.name) ||
        left.id.sourceId.localeCompare(right.id.sourceId)
      );
    });
}
