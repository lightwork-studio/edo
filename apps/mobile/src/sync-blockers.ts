import type { Food, Recipe } from "@edo/core";
import {
  type DiaryMeal,
  type NutritionTargetRecord,
  type openDiary,
  readCustomFoodSnapshot,
  readFavoriteSnapshot,
  readMealSnapshot,
  readMealTemplateSnapshot,
  readNutritionTargetSnapshot,
  readRecipeSnapshot,
  type SavedMealTemplate,
} from "@edo/storage";

type Diary = Awaited<ReturnType<typeof openDiary>>;
export type BlockerJournal = Pick<
  Diary["sync"]["journal"],
  "blockedRecordKeys" | "blockedReview" | "history"
>;
type Key = NonNullable<Parameters<BlockerJournal["blockedRecordKeys"]>[0]>;
type Review = NonNullable<ReturnType<BlockerJournal["blockedReview"]>>;
type AccountChange = NonNullable<Review["pulled"]>;
type Outcome = Review["blocked"]["result"];
type Reason =
  | Extract<Outcome, { status: "conflict" }>["reason"]
  | Extract<Outcome, { status: "rejected" }>["code"];

export type SyncBlocker = {
  readonly state: "blocked";
  readonly kind: Key["kind"];
  readonly reason: Reason;
  readonly operation: "put" | "delete";
  readonly next: Key | null;
  readonly weighIn?: {
    readonly phone: WeighInReviewSide;
    readonly account: WeighInReviewSide;
  };
  readonly meal?: {
    readonly phone: MealReviewSide;
    readonly account: MealReviewSide;
  };
  readonly customFood?: {
    readonly phone: CustomFoodReviewSide;
    readonly account: CustomFoodReviewSide;
  };
  readonly favorite?: {
    readonly phone: FavoriteReviewSide;
    readonly account: FavoriteReviewSide;
  };
  readonly recipe?: {
    readonly phone: RecipeReviewSide;
    readonly account: RecipeReviewSide;
  };
  readonly savedMeal?: {
    readonly phone: SavedMealReviewSide;
    readonly account: SavedMealReviewSide;
  };
  readonly nutritionTarget?: {
    readonly phone: NutritionTargetReviewSide;
    readonly account: NutritionTargetReviewSide;
  };
};

type ReviewSide<T> =
  | ({ readonly state: "live" } & T)
  | { readonly state: "deleted" | "unavailable" | "unknown" };

export type WeighInReviewSide = ReviewSide<{
  readonly kg: number;
  readonly localDay: string;
  readonly occurredAt: number;
}>;

export type MealReviewSide = ReviewSide<{ readonly meal: Omit<DiaryMeal, "id"> }>;
export type CustomFoodReviewSide = ReviewSide<{
  readonly food: Pick<Food, "name" | "preparation" | "nutrition">;
}>;
export type FavoriteReviewSide = ReviewSide<{
  readonly favorite: ReturnType<typeof readFavoriteSnapshot>;
}>;
export type RecipeReviewSide = ReviewSide<{ readonly recipe: Omit<Recipe, "id"> }>;
export type SavedMealReviewSide = ReviewSide<{ readonly template: Omit<SavedMealTemplate, "id"> }>;
export type NutritionTargetReviewSide = ReviewSide<{
  readonly snapshot: Omit<NutritionTargetRecord, "id">;
}>;

export function reviewQuantityFormatter(locale: string): (amount: number) => string {
  const formatter = new Intl.NumberFormat(locale);
  const decimal = formatter.format(1.1).replaceAll(formatter.format(1), "") || ".";
  return (amount) => amount.toString().replace(".", decimal);
}

const reviewPageSize = 20;

export function reviewItemPage<T>(items: readonly T[], page: number) {
  const total = items.length;
  const start = page * reviewPageSize;
  const end = Math.min(start + reviewPageSize, total);
  return { items: items.slice(start, end), total, start, end };
}

function weighInValues(content: Record<string, unknown>, id: string): WeighInReviewSide {
  const { id: contentId, kg, localDay, occurredAt } = content;
  if (
    contentId !== id ||
    typeof kg !== "number" ||
    !Number.isFinite(kg) ||
    kg <= 0 ||
    typeof localDay !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(localDay) ||
    typeof occurredAt !== "number" ||
    !Number.isSafeInteger(occurredAt) ||
    !Number.isFinite(new Date(occurredAt).getTime())
  ) {
    return { state: "unavailable" };
  }
  const day = new Date(`${localDay}T00:00:00.000Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== localDay) {
    return { state: "unavailable" };
  }
  return { state: "live", kg, localDay, occurredAt };
}

function capturedValues<T extends { readonly id: string }>(
  content: Record<string, unknown>,
  id: string,
  read: (input: unknown) => T,
): Omit<T, "id"> | null {
  if (content.id !== id) return null;
  try {
    const { id: snapshotId, ...snapshot } = read(content);
    return snapshotId === id ? snapshot : null;
  } catch {
    return null;
  }
}

function mealValues(content: Record<string, unknown>, id: string): MealReviewSide {
  const meal = capturedValues(content, id, readMealSnapshot);
  return meal ? { state: "live", meal } : { state: "unavailable" };
}

function customFoodValues(content: Record<string, unknown>, id: string): CustomFoodReviewSide {
  try {
    const food = readCustomFoodSnapshot(content);
    if (food.id.sourceId === id) {
      const { name, preparation, nutrition } = food;
      return { state: "live", food: { name, preparation, nutrition } };
    }
  } catch {
    // Older or unreadable local snapshots cannot be displayed as current values.
  }
  return { state: "unavailable" };
}

function favoriteValues(content: Record<string, unknown>, id: string): FavoriteReviewSide {
  try {
    return { state: "live", favorite: readFavoriteSnapshot(content, id) };
  } catch {
    return { state: "unavailable" };
  }
}

function recipeValues(content: Record<string, unknown>, id: string): RecipeReviewSide {
  const recipe = capturedValues(content, id, readRecipeSnapshot);
  return recipe ? { state: "live", recipe } : { state: "unavailable" };
}

function savedMealValues(content: Record<string, unknown>, id: string): SavedMealReviewSide {
  const template = capturedValues(content, id, readMealTemplateSnapshot);
  return template ? { state: "live", template } : { state: "unavailable" };
}

function nutritionTargetValues(
  content: Record<string, unknown>,
  id: string,
): NutritionTargetReviewSide {
  const snapshot = capturedValues(content, id, readNutritionTargetSnapshot);
  return snapshot ? { state: "live", snapshot } : { state: "unavailable" };
}

function latestAccountSide<T>(
  review: Review,
  key: Key,
  decode: (content: Record<string, unknown>, id: string) => ReviewSide<T>,
  resolveLiveDisagreement?: (verified: T) => ReviewSide<T>,
): ReviewSide<T> {
  function read(change: AccountChange): ReviewSide<T> {
    if (change.kind !== key.kind || change.id !== key.id) return { state: "unavailable" };
    return change.state === "live" ? decode(change.content, key.id) : { state: change.state };
  }

  const { result } = review.blocked;
  const reported = result.status === "conflict" ? result.current : null;
  const { pulled } = review;
  const latest = !reported || (pulled && pulled.revision >= reported.revision) ? pulled : reported;
  if (!latest || latest.revision < (review.baseRevision ?? 0)) return { state: "unknown" };
  const other = latest === pulled ? reported : pulled;
  const side = read(latest);
  // A favorite can be re-starred after another client observes its deletion.
  if (side.state === "live" && other?.state === "deleted" && key.kind !== "favorite") {
    return { state: "unavailable" };
  }
  if (other?.revision !== latest.revision) return side;
  // A complete authenticated copy can fill an omitted body at the same revision.
  if (latest.state === "unavailable" && other.state === "live") return read(other);
  if (other.state === "unavailable" && side.state === "live") return side;
  const comparison = read(other);
  if (JSON.stringify(side) === JSON.stringify(comparison)) return side;
  if (side.state === "live" && comparison.state === "live" && resolveLiveDisagreement) {
    return resolveLiveDisagreement(side);
  }
  return { state: "unavailable" };
}

export function syncBlockerNotice(journal: BlockerJournal): "blocked" | "clear" | "error" {
  try {
    if (!journal.history()) return "clear";
    return journal.blockedRecordKeys(null, 1).keys.length ? "blocked" : "clear";
  } catch {
    return "error";
  }
}

export function readSyncBlocker(
  journal: BlockerJournal,
  after: Key | null,
): SyncBlocker | { readonly state: "empty" | "changed" | "error"; readonly next: Key | null } {
  let next: Key | null = null;
  try {
    const page = journal.blockedRecordKeys(after, 1);
    next = page.next;
    const key = page.keys[0];
    if (!key) return { state: after === null ? "empty" : "changed", next };
    const review = journal.blockedReview(key);
    if (!review) return { state: "changed", next };
    const result = review.blocked.result;
    const { device } = review;
    return {
      state: "blocked",
      kind: key.kind,
      reason: result.status === "conflict" ? result.reason : result.code,
      operation: device.op,
      next,
      ...(key.kind === "weigh-in" && {
        weighIn: {
          phone: device.op === "put" ? weighInValues(device.content, key.id) : { state: "deleted" },
          account: latestAccountSide(review, key, weighInValues),
        },
      }),
      ...(key.kind === "meal" && {
        meal: {
          phone: device.op === "put" ? mealValues(device.content, key.id) : { state: "deleted" },
          account: latestAccountSide(review, key, mealValues),
        },
      }),
      ...(key.kind === "custom-food" && {
        customFood: {
          phone:
            device.op === "put" ? customFoodValues(device.content, key.id) : { state: "deleted" },
          account: latestAccountSide(review, key, customFoodValues),
        },
      }),
      ...(key.kind === "favorite" && {
        favorite: {
          phone:
            device.op === "put" ? favoriteValues(device.content, key.id) : { state: "deleted" },
          account: latestAccountSide(review, key, favoriteValues, ({ favorite }) => ({
            state: "live",
            favorite: { id: favorite.id, details: "unavailable" },
          })),
        },
      }),
      ...(key.kind === "recipe" && {
        recipe: {
          phone: device.op === "put" ? recipeValues(device.content, key.id) : { state: "deleted" },
          account: latestAccountSide(review, key, recipeValues),
        },
      }),
      ...(key.kind === "meal-template" && {
        savedMeal: {
          phone:
            device.op === "put" ? savedMealValues(device.content, key.id) : { state: "deleted" },
          account: latestAccountSide(review, key, savedMealValues),
        },
      }),
      ...(key.kind === "nutrition-target" && {
        nutritionTarget: {
          phone:
            device.op === "put"
              ? nutritionTargetValues(device.content, key.id)
              : { state: "deleted" },
          account: latestAccountSide(review, key, nutritionTargetValues),
        },
      }),
    };
  } catch {
    return { state: "error", next };
  }
}
