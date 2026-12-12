import { type Nutrients, roundNutritionForDisplay, sumKnownNutrient } from "@edo/core";
import { displayNumber, nutrientValue } from "./diary-view.ts";
import type { Strings } from "./strings.ts";

/** The German, Austrian and Swiss reference value for adults. */
export const suggestedFiberGoalG = 30;
export const minimumFiberGoalG = 1;
export const maximumFiberGoalG = 200;
const preferenceVersion = 1;

export interface FiberIntake {
  /** Fiber from the items that report it. */
  readonly grams: number;
  /** Items without a fiber value. */
  readonly unknown: number;
}

export function validFiberGoal(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimumFiberGoalG &&
    value <= maximumFiberGoalG
  );
}

/**
 * Read the device preference file. Anything unreadable leaves fiber tracking off. Later versions
 * must keep `fiberGoalG` readable by version 1.
 */
export function parseFiberPreference(text: string): number | null {
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const goal = (value as { fiberGoalG?: unknown }).fiberGoalG;
    return validFiberGoal(goal) ? goal : null;
  } catch {
    return null;
  }
}

export function serializeFiberPreference(goal: number | null): string {
  if (goal !== null && !validFiberGoal(goal)) throw new RangeError("Invalid fiber goal");
  return JSON.stringify({ version: preferenceVersion, fiberGoalG: goal });
}

export function fiberIntake(items: readonly Nutrients[]): FiberIntake | null {
  try {
    const { total, unknown } = sumKnownNutrient(items, "fiberG");
    return { grams: total, unknown };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function describeFiberAverage(intake: FiberIntake | null, locale: string, t: Strings) {
  if (intake === null) return { amount: null, spoken: t.unavailable };
  const incomplete = intake.unknown > 0;
  let grams = intake.grams;
  if (incomplete) {
    // Truncate at the displayed precision so the label remains a lower bound.
    grams = grams < 0.1 ? 0 : Number(String(grams).replace(/^(\d+\.\d)\d+$/, "$1"));
  }
  const amount = displayNumber(grams, locale, 1);
  const measured = `${amount} g`;
  return {
    amount: incomplete ? `≥${amount}` : amount,
    spoken: incomplete ? t.fibreAtLeast(measured) : measured,
  };
}

function roundGrams(grams: number): number {
  return (
    roundNutritionForDisplay({
      kcal: null,
      proteinG: null,
      availableCarbohydratesG: null,
      fatG: null,
      fiberG: grams,
    }).fiberG ?? grams
  );
}

export type FiberState = "left" | "at-most-left" | "reached";

/**
 * Fiber is a goal to reach rather than a budget. Reported values alone can reach it. Below the
 * goal, items without fiber data make the remaining amount an upper bound.
 */
export function fiberProgress(intake: FiberIntake, goal: number) {
  const grams = roundGrams(intake.grams);
  const fraction = Math.min(grams / goal, 1);
  if (grams >= goal) return { grams, fraction, state: "reached" as const, remaining: 0 };
  const state: FiberState = intake.unknown > 0 ? "at-most-left" : "left";
  return { grams, fraction, state, remaining: roundGrams(goal - grams) };
}

/** Name the foods without fiber data, at most three, in diary order. */
export function foodsWithoutFiber(
  items: readonly { readonly food: { readonly name: string }; readonly nutrients: Nutrients }[],
  t: Strings,
): string | null {
  const names = [
    ...new Set(
      items.filter((item) => item.nutrients.fiberG === null).map((item) => item.food.name),
    ),
  ];
  if (names.length === 0) return null;
  const shown = names.slice(0, 3).join(", ");
  return t.fibreUnknownFoods(
    names.length > 3 ? `${shown} ${t.fibreMoreFoods(names.length - 3)}` : shown,
  );
}

export function describeFiber(
  intake: FiberIntake | null,
  goal: number,
  locale: string,
  t: Strings,
) {
  const goalText = nutrientValue(goal, locale, "g");
  if (intake === null) {
    return {
      fraction: undefined,
      amount: "—",
      direction: "",
      compact: "—",
      detail: `${t.fibre} · — / ${displayNumber(goal, locale)}`,
      balance: null,
      spokenBalance: null,
      spoken: `${t.fibre} ${t.unavailable}, ${goalText} ${t.targetLabel}`,
    };
  }
  const progress = fiberProgress(intake, goal);
  const eaten = displayNumber(progress.grams, locale);
  const remaining = nutrientValue(progress.remaining, locale, "g");
  const incomplete = intake.unknown > 0;
  const eatenSpoken = incomplete
    ? t.fibreAtLeast(nutrientValue(progress.grams, locale, "g"))
    : nutrientValue(progress.grams, locale, "g");
  const balance = {
    left: `${remaining} ${t.targetLeft}`,
    "at-most-left": `≤ ${remaining} ${t.targetLeft}`,
    reached: t.fibreReached,
  }[progress.state];
  return {
    fraction: progress.fraction,
    amount: {
      left: remaining,
      "at-most-left": `≤ ${remaining}`,
      reached: `${incomplete ? "≥ " : ""}${nutrientValue(progress.grams, locale, "g")}`,
    }[progress.state],
    direction: progress.state === "reached" ? t.fibreReached : t.targetLeft,
    compact:
      progress.state === "reached"
        ? "✓"
        : `${progress.state === "at-most-left" ? "≤" : ""}${remaining}`,
    detail: `${t.fibre} · ${incomplete ? "≥" : ""}${eaten} / ${displayNumber(goal, locale)}`,
    balance,
    spokenBalance: progress.state === "at-most-left" ? t.fibreAtMostLeft(remaining) : balance,
    spoken: [
      `${t.fibre} ${eatenSpoken} ${t.targetEaten}`,
      `${goalText} ${t.targetLabel}`,
      ...(progress.state === "at-most-left"
        ? [t.fibreAtMostLeft(remaining), t.fibreUnknownCount(intake.unknown)]
        : [balance]),
    ].join(", "),
  };
}
