import { type Description, type ObjectDescription, object } from "./description.ts";

/*
 * Record content for release 0.1. The server projector validates submitted content against these
 * descriptions, and `pnpm contract:freeze` writes them into the frozen release.
 */

const text: Description = { type: "text" };
const id: Description = { type: "id" };
const positive: Description = { type: "number", minimum: 0, exclusiveMinimum: true };
const nonNegative: Description = { type: "number", minimum: 0 };
const nutrientValue: Description = { type: "nullable", of: nonNegative };
const choice = (...values: string[]): Description => ({ type: "enum", values });
const provider = choice("bls", "open-food-facts", "usda", "local");
const items = (of: ObjectDescription, minItems = 1): Description => ({
  type: "keyed-items",
  of,
  minItems,
});

const nutrients = object({
  kcal: nutrientValue,
  proteinG: nutrientValue,
  availableCarbohydratesG: nutrientValue,
  fatG: nutrientValue,
  fiberG: nutrientValue,
});
const food = object({
  id: object({ provider, sourceId: text }),
  name: text,
  release: { type: "nullable", of: text },
  preparation: choice("raw", "cooked", "as-sold", "prepared", "unknown"),
  nutrition: object(
    {
      basis: choice("per-100-g", "per-100-ml", "per-portion"),
      nutrients,
      portionSize: object({ amount: positive, unit: choice("g", "ml") }),
      gramsPerMilliliter: positive,
    },
    ["portionSize", "gramsPerMilliliter"],
  ),
});
const capturedItem = object({
  id,
  food,
  portion: object({ amount: positive, unit: choice("g", "ml", "portion") }),
  nutrients,
});

export const recordContent0_1: Readonly<Record<string, ObjectDescription>> = {
  meal: object(
    {
      id,
      localDay: { type: "local-day" },
      occurredAt: { type: "instant" },
      utcOffsetMinutes: { type: "number", integer: true, minimum: -1439, maximum: 1439 },
      items: items(capturedItem, 0),
    },
    ["utcOffsetMinutes"],
  ),
  "custom-food": food,
  recipe: object(
    {
      id,
      name: text,
      ingredients: items(capturedItem),
      servings: positive,
      cookedWeightG: positive,
    },
    ["cookedWeightG"],
  ),
  "meal-template": object({ id, name: text, items: items(capturedItem) }),
  favorite: object({ provider, sourceId: id, food }, ["food"]),
  "weigh-in": object({
    id,
    localDay: { type: "local-day" },
    occurredAt: { type: "instant" },
    kg: positive,
  }),
  "nutrition-target": object({
    id,
    effectiveDay: { type: "local-day" },
    configuredAt: { type: "instant" },
    mode: choice("manual", "calculated"),
    target: object({
      kcal: positive,
      proteinG: nonNegative,
      fatG: nonNegative,
      availableCarbohydratesG: nonNegative,
    }),
  }),
};

const recordContentByRelease: Readonly<
  Record<string, Readonly<Record<string, ObjectDescription>>>
> = { "0.1": recordContent0_1 };

/** The content description of a record kind in a release, or undefined when it has none. */
export function recordContent(release: string, kind: string): ObjectDescription | undefined {
  const kinds = Object.hasOwn(recordContentByRelease, release)
    ? recordContentByRelease[release]
    : undefined;
  return kinds && Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
}

/** Rules that span fields or records. The server enforces them in code. */
export const recordRules0_1: readonly string[] = [
  "A record's content id equals its record ID, except for favourites and custom foods.",
  "A favourite's record ID is the JSON pair [provider, sourceId]. Its optional food snapshot is allowed only for open-food-facts, with a release and the same provider and source ID.",
  "A custom food's id is { provider: 'local', sourceId: <record ID> }, its release is null and its record ID does not start with 'recipe:'.",
  "Keyed items are matched by id. Each list repeats no id.",
  "A writer cannot add or change fields outside its release. Fields it omits that a later release stored are kept.",
  "A meal that omits utcOffsetMinutes keeps the stored offset while its localDay and occurredAt are unchanged.",
  "A nutrition target's carbohydrates fill the energy left after protein and fat. A stored target with an ID never changes.",
  "A recipe's servings and cooked weight must produce valid portions.",
  "A deleted record ID cannot be written again, except a favourite whose writer observed the deletion.",
];
