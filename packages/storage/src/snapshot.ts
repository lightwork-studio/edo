import {
  type DiaryItem,
  type DiaryMeal,
  type Food,
  type FoodId,
  type FoodNutrition,
  type Nutrients,
  type Portion,
  quickKcalRelease,
  quickKcalSourceId,
} from "@edo/core";

// Both diary projections alias their snapshot row as item. Match the calorie-only
// shape as well as provenance because old meal archives allow arbitrary food IDs.
export const quickKcalSnapshotSql = `(
    json_extract(item.snapshot, '$.food.id.provider') IS 'local'
    AND json_extract(item.snapshot, '$.food.id.sourceId') IS '${quickKcalSourceId}'
    AND json_extract(item.snapshot, '$.food.release') IS '${quickKcalRelease}'
    AND json_extract(item.snapshot, '$.food.nutrition.basis') IS 'per-portion'
    AND json_extract(item.snapshot, '$.portion.unit') IS 'portion'
    AND json_extract(item.snapshot, '$.portion.amount') IS 1
    AND json_extract(item.snapshot, '$.food.nutrition.nutrients.kcal') IS NOT NULL
    AND json_extract(item.snapshot, '$.food.nutrition.nutrients.kcal')
      IS json_extract(item.snapshot, '$.nutrients.kcal')
    AND json_type(item.snapshot, '$.food.nutrition.nutrients.proteinG') IS 'null'
    AND json_type(item.snapshot, '$.food.nutrition.nutrients.availableCarbohydratesG') IS 'null'
    AND json_type(item.snapshot, '$.food.nutrition.nutrients.fatG') IS 'null'
    AND json_type(item.snapshot, '$.food.nutrition.nutrients.fiberG') IS 'null'
    AND json_type(item.snapshot, '$.nutrients.proteinG') IS 'null'
    AND json_type(item.snapshot, '$.nutrients.availableCarbohydratesG') IS 'null'
    AND json_type(item.snapshot, '$.nutrients.fatG') IS 'null'
    AND json_type(item.snapshot, '$.nutrients.fiberG') IS 'null'
  )`;

function object(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`Invalid diary ${name}`);
  }
  return value as Record<string, unknown>;
}

function diaryText(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`Invalid diary ${name}`);
  }
  return value;
}

export function diaryId(value: unknown, name: string): string {
  const id = diaryText(value, name);
  // SQLite stores UTF-8. A lone surrogate would be replaced and could alias another record ID.
  if (id.includes("\0") || /[\uD800-\uDFFF]/u.test(id)) {
    throw new TypeError(`Invalid diary ${name}`);
  }
  return id;
}

export function readDay(day: unknown): string {
  if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const date = new Date(`${day}T00:00:00.000Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day) return day;
  }
  throw new TypeError("Invalid diary calendar day");
}

export function readInstant(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    !Number.isFinite(new Date(value).getTime())
  ) {
    throw new TypeError("Invalid diary event time");
  }
  return value;
}

export function readUtcOffset(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || Math.abs(value) >= 24 * 60) {
    throw new TypeError("Invalid diary UTC offset");
  }
  return value;
}

export function decodeSnapshot(json: unknown): Omit<DiaryItem, "id"> {
  return readSnapshot(JSON.parse(diaryText(json, "item snapshot")));
}

function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`Invalid diary ${name}`);
  }
  return value;
}

function readPortion(input: unknown): Portion {
  const { amount, unit } = object(input, "portion");
  if (unit !== "g" && unit !== "ml" && unit !== "portion") {
    throw new TypeError("Invalid diary portion unit");
  }
  return { amount: positive(amount, "portion amount"), unit };
}

function readNutrients(input: unknown): Nutrients {
  const data = object(input, "nutrients");
  const nutrient = (key: keyof Nutrients): number | null => {
    const value = data[key];
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`Invalid diary nutrient ${key}`);
    }
    return value;
  };
  return {
    kcal: nutrient("kcal"),
    proteinG: nutrient("proteinG"),
    availableCarbohydratesG: nutrient("availableCarbohydratesG"),
    fatG: nutrient("fatG"),
    fiberG: nutrient("fiberG"),
  };
}

export function decodeCapturedNutrients(json: unknown): Nutrients {
  return readNutrients(JSON.parse(diaryText(json, "captured nutrients")));
}

function readFoodNutrition(input: unknown): FoodNutrition {
  const { basis, nutrients, portionSize, gramsPerMilliliter } = object(input, "food nutrition");
  if (basis !== "per-100-g" && basis !== "per-100-ml" && basis !== "per-portion") {
    throw new TypeError("Invalid diary nutrition basis");
  }

  const size = portionSize === undefined ? undefined : readPortion(portionSize);
  if (size?.unit === "portion") {
    throw new TypeError("Invalid diary measured portion size");
  }
  return {
    basis,
    nutrients: readNutrients(nutrients),
    ...(size === undefined ? {} : { portionSize: { amount: size.amount, unit: size.unit } }),
    ...(gramsPerMilliliter === undefined
      ? {}
      : { gramsPerMilliliter: positive(gramsPerMilliliter, "density") }),
  };
}

export function readFoodId(input: unknown): FoodId {
  const { provider, sourceId } = object(input, "food ID");
  if (
    provider !== "bls" &&
    provider !== "open-food-facts" &&
    provider !== "usda" &&
    provider !== "local"
  ) {
    throw new TypeError("Invalid diary food provider");
  }
  return { provider, sourceId: diaryText(sourceId, "food source ID") };
}

export function readFood(input: unknown): Food {
  const { id, name, release, preparation, nutrition } = object(input, "food");
  const identity = readFoodId(id);
  if (
    preparation !== "raw" &&
    preparation !== "cooked" &&
    preparation !== "as-sold" &&
    preparation !== "prepared" &&
    preparation !== "unknown"
  ) {
    throw new TypeError("Invalid diary food preparation");
  }
  return {
    id: identity,
    name: diaryText(name, "food name"),
    release: release === null ? null : diaryText(release, "catalog release"),
    preparation,
    nutrition: readFoodNutrition(nutrition),
  };
}

/** Check the stored representation without recalculating a historical nutrient value. */
export function readSnapshot(input: unknown): Omit<DiaryItem, "id"> {
  const { portion, food, nutrients } = object(input, "item snapshot");
  return {
    portion: readPortion(portion),
    food: readFood(food),
    nutrients: readNutrients(nutrients),
  };
}

/** Read the captured meal fields supported by this version of the diary. */
export function readMealSnapshot(input: unknown): DiaryMeal {
  const meal = object(input, "meal snapshot");
  if (!Array.isArray(meal.items)) throw new TypeError("Invalid diary meal items");
  const items: DiaryItem[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < meal.items.length; index++) {
    const raw = object(meal.items[index], "meal item");
    const id = diaryId(raw.id, "item ID");
    if (ids.has(id)) throw new TypeError("Duplicate diary meal item ID");
    ids.add(id);
    items.push({ id, ...readSnapshot(raw) });
  }
  const utcOffsetMinutes = readUtcOffset(meal.utcOffsetMinutes);
  if (meal.utcOffsetMinutes === null) throw new TypeError("Invalid diary UTC offset");
  return {
    id: diaryId(meal.id, "meal ID"),
    localDay: readDay(meal.localDay),
    occurredAt: readInstant(meal.occurredAt),
    ...(utcOffsetMinutes === undefined ? {} : { utcOffsetMinutes }),
    items,
  };
}
