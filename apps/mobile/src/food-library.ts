import { type FoodNutrition, nutritionForPortion, roundNutritionForDisplay } from "@edo/core";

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
