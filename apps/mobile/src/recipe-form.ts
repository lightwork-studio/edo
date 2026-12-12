import {
  createDiaryItem,
  type DiaryItem,
  type Food,
  foodForRecipe,
  nutritionForPortion,
  type Portion,
  type Recipe,
  sumNutrition,
  updateDiaryPortion,
} from "@edo/core";
import { defaultFoodPortion, readAmount } from "./diary-view";

export type IngredientDraft = {
  original: DiaryItem;
  amount?: string;
  unit: Portion["unit"];
};

export type IngredientLayout = { y: number; height: number };
export type IngredientScrollFrame = {
  top: number;
  height: number;
  offset: number;
  contentHeight: number;
};

function ingredientCenter(row: IngredientLayout): number {
  return row.y + row.height / 2;
}

export function ingredientDragBounds(
  row: IngredientLayout,
  first: IngredientLayout,
  last: IngredientLayout,
) {
  const center = ingredientCenter(row);
  // The active row's center can pass either neighbor even when their heights differ.
  return { min: ingredientCenter(first) - center - 1, max: ingredientCenter(last) - center + 1 };
}

export function ingredientDragHasMoved(startY: number, pointerY: number): boolean {
  return Math.abs(pointerY - startY) >= 8;
}

export type IngredientDrag = {
  id: string;
  startY: number;
  pointerY: number;
  startOffset: number;
  min: number;
  max: number;
  /** Set once the finger passes touch jitter. Scrolling cannot undo it. */
  moved: boolean;
};

export function trackIngredientPointer(drag: IngredientDrag, pointerY: number) {
  drag.pointerY = pointerY;
  if (!drag.moved) drag.moved = ingredientDragHasMoved(drag.startY, pointerY);
}

export function ingredientDragDisplacement(drag: IngredientDrag, offset: number): number {
  if (!drag.moved) return 0;
  const distance = drag.pointerY - drag.startY + offset - drag.startOffset;
  return Math.max(drag.min, Math.min(drag.max, distance));
}

export function ingredientEdgeScroll(
  frame: IngredientScrollFrame,
  startY: number,
  pointerY: number,
  moved = ingredientDragHasMoved(startY, pointerY),
): number {
  if (frame.height <= 0 || !moved) return frame.offset;
  const edge = Math.min(52, frame.height / 4);
  const position = pointerY - frame.top;
  // Scroll only toward where the finger has moved, so a drag from an edge zone runs with it.
  const direction =
    position < edge && pointerY < startY
      ? -1
      : position > frame.height - edge && pointerY > startY
        ? 1
        : 0;
  if (direction === 0) return frame.offset;
  const next = frame.offset + direction * 20;
  return Math.max(0, Math.min(next, Math.max(0, frame.contentHeight - frame.height)));
}

export function ingredientDropIndex(
  ingredients: readonly IngredientDraft[],
  layouts: ReadonlyMap<string, IngredientLayout>,
  id: string,
  displacement: number,
): number | null {
  const source = layouts.get(id);
  if (!source || !Number.isFinite(displacement)) return null;
  const center = ingredientCenter(source) + displacement;
  let previousY = -Infinity;
  let index = 0;
  for (const { original } of ingredients) {
    const row = layouts.get(original.id);
    // Layout callbacks can be pending after an edit changes the visual order.
    if (!row || row.y <= previousY || row.height <= 0) return null;
    previousY = row.y;
    if (original.id !== id && center > ingredientCenter(row)) index += 1;
  }
  return index;
}

export function moveRecipeIngredient(
  ingredients: IngredientDraft[],
  id: string,
  targetIndex: number,
): IngredientDraft[] {
  const sourceIndex = ingredients.findIndex(({ original }) => original.id === id);
  const ingredient = ingredients[sourceIndex];
  if (
    !ingredient ||
    !Number.isInteger(targetIndex) ||
    targetIndex < 0 ||
    targetIndex >= ingredients.length ||
    targetIndex === sourceIndex
  ) {
    return ingredients;
  }
  const moved = [...ingredients];
  moved.splice(sourceIndex, 1);
  moved.splice(targetIndex, 0, ingredient);
  return moved;
}

export function ingredientDeleteReveal(revealed: boolean, dx: number, dy: number): boolean {
  const distance = Math.abs(dx);
  if (
    !Number.isFinite(distance) ||
    !Number.isFinite(dy) ||
    distance < 40 ||
    distance <= Math.abs(dy) * 1.5
  ) {
    return revealed;
  }
  return dx < 0;
}

export function newRecipeIngredient(id: string, food: Food): IngredientDraft {
  const portion = defaultFoodPortion(food);
  return { original: createDiaryItem(id, food, portion), unit: portion.unit };
}

export function ingredientUnits({ original }: IngredientDraft): Portion["unit"][] {
  const units: Portion["unit"][] = ["g", "ml", "portion"];
  return units.filter((unit) => {
    if (unit === original.portion.unit) return true;
    try {
      nutritionForPortion(original.food.nutrition, { amount: 1, unit });
      return true;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return false;
    }
  });
}

export function ingredientUnitChange(
  draft: IngredientDraft,
  unit: Portion["unit"],
): Pick<IngredientDraft, "amount" | "unit"> {
  if (unit === draft.unit) return draft;
  return {
    unit,
    amount: unit === draft.original.portion.unit ? undefined : unit === "portion" ? "1" : "100",
  };
}

export function recipeIngredient({ original, amount, unit }: IngredientDraft): DiaryItem | null {
  const quantity = amount === undefined ? original.portion.amount : readAmount(amount);
  if (quantity === null) return null;
  if (quantity === original.portion.amount && unit === original.portion.unit) return original;
  try {
    return updateDiaryPortion(original, { amount: quantity, unit });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

export function recipeIngredientNutrition({ food, portion }: DiaryItem) {
  return nutritionForPortion(food.nutrition, portion);
}

export function previewRecipe(
  name: string,
  ingredients: readonly DiaryItem[],
  servings: number | null,
  cookedWeightG: number | undefined | null,
) {
  if (!ingredients.length || servings === null || cookedWeightG === null) return null;
  const draft: Omit<Recipe, "id"> = {
    name: name.trim(),
    ingredients,
    servings,
    ...(cookedWeightG !== undefined && { cookedWeightG }),
  };
  try {
    const { nutrition } = foodForRecipe({ ...draft, id: "preview", name: draft.name || "Preview" });
    return {
      draft,
      portion: nutrition,
      batch: sumNutrition(ingredients.map(recipeIngredientNutrition)),
    };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}
