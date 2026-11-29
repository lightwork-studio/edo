import {
  type DailyNutritionTarget,
  type Nutrients,
  roundEnergyKcal,
  sevenDayWeightAverage,
  type WeighIn,
} from "@edo/core";
import type { DiaryProgressStore, DiaryStore, NutritionTargetRecord } from "@edo/storage";
import {
  addDays,
  calendarDate,
  displayNumber,
  entryTime,
  localDay,
  totalNutrition,
} from "./diary-view.ts";
import { type FiberIntake, fiberIntake } from "./fiber.ts";

export type ProgressRange = 7 | 30 | 90;

export const macroWindowDays = 28;

interface NutritionDay {
  readonly nutrition: Nutrients | null;
  readonly fiber: FiberIntake | null;
  readonly target: NutritionTargetRecord | null;
}

export interface WeightPoint {
  readonly day: string;
  readonly measured: WeighIn | null;
  readonly averageKg: number | null;
}

export function weightWindowStart(through: string, days: number): string {
  const first = addDays(through, 1 - days);
  return first < "0000-01-01" ? "0000-01-01" : first;
}

export function recentWeightEnd(today: string): string {
  // The time zones at either side of the date line can differ by 26 hours.
  return addDays(today, 2);
}

export function latestWeightReadings(weighIns: readonly WeighIn[]): WeighIn[] {
  return [...weighIns].sort((left, right) => {
    if (left.occurredAt !== right.occurredAt) return right.occurredAt - left.occurredAt;
    if (left.id === right.id) return 0;
    return left.id < right.id ? 1 : -1;
  });
}

export function displayWeightDelta(kg: number, priorKg: number, locale: string): string {
  // Use the same rounding as the two readings displayed in the history list.
  const displayed = (weight: number) =>
    Number(displayNumber(weight, "en-US", 1).replaceAll(",", ""));
  const delta = displayed(kg) - displayed(priorKg);
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const amount = number.format(Math.abs(delta));
  const sign = delta === 0 ? "±" : delta < 0 ? "−" : "+";
  return `${sign}${amount}`;
}

export function prepareWeighIn(
  id: string,
  day: string,
  kg: number | null,
  now: Date,
  previous?: WeighIn | null,
): { entry: WeighIn; error: null } | { entry: null; error: "day" | "weight" } {
  const chosen = validWeighInDay(day, localDay(now));
  if (!chosen) return { entry: null, error: "day" };
  if (kg === null) return { entry: null, error: "weight" };
  const { day: recordDay, occurredAt } = entryTime(chosen, now);
  const entry =
    previous?.localDay === recordDay && previous.kg === kg
      ? previous
      : { id, localDay: recordDay, occurredAt, kg };
  return { entry, error: null };
}

export function weightPoints(
  today: string,
  days: ProgressRange,
  weighIns: readonly WeighIn[],
): WeightPoint[] {
  const recent = new Map<string, WeighIn>();
  for (const record of weighIns) {
    const known = recent.get(record.localDay);
    if (
      !known ||
      record.occurredAt > known.occurredAt ||
      (record.occurredAt === known.occurredAt && record.id > known.id)
    ) {
      recent.set(record.localDay, record);
    }
  }
  const readings = [...recent.values()];
  return Array.from({ length: days }, (_, index) => {
    const day = addDays(today, index + 1 - days);
    const start = weightWindowStart(day, 7);
    const window = readings.filter((entry) => entry.localDay >= start && entry.localDay <= day);
    return {
      day,
      measured: recent.get(day) ?? null,
      averageKg: sevenDayWeightAverage(day, window).kg,
    };
  });
}

function measuredMean(values: readonly (number | null)[]): number | null {
  if (values.length === 0) return null;
  let mean = 0;
  for (const [index, value] of values.entries()) {
    if (value === null) return null;
    mean += (value - mean) / (index + 1);
  }
  return mean;
}

/** Average the reported fiber per day. Any missing value makes the average a lower bound. */
function averageFiber(days: readonly (FiberIntake | null)[]): FiberIntake | null {
  const grams = measuredMean(days.map((day) => day?.grams ?? null));
  if (grams === null) return null;
  return { grams, unknown: days.reduce((count, day) => count + (day?.unknown ?? 0), 0) };
}

export function progressSummary(
  diary: Pick<DiaryStore, "listMeals"> &
    Pick<DiaryProgressStore, "listWeighIns" | "nutritionTargetAt" | "listDailyNutrition">,
  today: string,
  range: ProgressRange,
) {
  const weights = diary.listWeighIns(weightWindowStart(today, range + 6), recentWeightEnd(today));
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(today, index - 6);
    const meals = diary.listMeals(day);
    const hasMeals = meals.some((meal) => meal.items.length > 0);
    const nutrition = hasMeals ? totalNutrition(meals) : null;
    const fiber = hasMeals
      ? fiberIntake(meals.flatMap((meal) => meal.items.map((item) => item.nutrients)))
      : null;
    const target = diary.nutritionTargetAt(day);
    const kcal = nutrition?.kcal ?? null;
    const targetKcal = target?.target.kcal ?? null;
    const overTargetKcal =
      day !== today && kcal !== null && targetKcal !== null
        ? Math.max(0, roundEnergyKcal(kcal) - roundEnergyKcal(targetKcal))
        : null;
    return { day, nutrition, fiber, hasMeals, target, overTargetKcal };
  });
  const completed = days.filter((entry) => entry.day !== today && entry.hasMeals);
  const calorieChecks = completed.flatMap(({ overTargetKcal }) =>
    overTargetKcal === null ? [] : [overTargetKcal > 0],
  );
  const oldestMacroDay = addDays(today, -macroWindowDays);
  const macroStart = oldestMacroDay < "0000-01-01" ? "0000-01-01" : oldestMacroDay;
  const lastOlderDay = addDays(today, -days.length);
  let macroDays: NutritionDay[] | null;
  try {
    const earlier =
      lastOlderDay < macroStart ? [] : diary.listDailyNutrition(macroStart, lastOlderDay);
    macroDays = [
      ...earlier.map(({ day, nutrition, fiber }) => ({
        nutrition,
        fiber: fiber === null ? null : { grams: fiber.total, unknown: fiber.unknown },
        target: diary.nutritionTargetAt(day),
      })),
      ...completed,
    ];
  } catch {
    macroDays = null;
  }
  const macroSamples = macroDays ?? [];
  const mean = (entries: readonly NutritionDay[], key: keyof Nutrients) =>
    measuredMean(entries.map((entry) => entry.nutrition?.[key] ?? null));
  const meanTarget = (entries: readonly NutritionDay[], key: keyof DailyNutritionTarget) =>
    measuredMean(entries.map((entry) => entry.target?.target[key] ?? null));
  const proteinChecks = macroSamples.flatMap(({ nutrition, target }) => {
    const grams = nutrition?.proteinG;
    return grams != null && target ? [grams >= target.target.proteinG] : [];
  });
  return {
    days,
    points: weightPoints(today, range, weights),
    latestWeight: latestWeightReadings(weights)[0] ?? null,
    completedDays: completed.length,
    calorieOverTargetDays: calorieChecks.length ? calorieChecks.filter(Boolean).length : null,
    averageCalories: mean(completed, "kcal"),
    macroHistoryUnavailable: macroDays === null,
    averageMacros: {
      proteinG: mean(macroSamples, "proteinG"),
      availableCarbohydratesG: mean(macroSamples, "availableCarbohydratesG"),
      fatG: mean(macroSamples, "fatG"),
    },
    averageTargets: {
      kcal: meanTarget(completed, "kcal"),
      proteinG: meanTarget(macroSamples, "proteinG"),
      availableCarbohydratesG: meanTarget(macroSamples, "availableCarbohydratesG"),
      fatG: meanTarget(macroSamples, "fatG"),
    },
    averageFiber: averageFiber(macroSamples.map((entry) => entry.fiber)),
    proteinTargetDays: proteinChecks.length,
    proteinHits: proteinChecks.filter(Boolean).length,
  };
}

export function validWeighInDay(value: string, today: string): string | null {
  const day = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today) return null;
  const date = calendarDate(day);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}
