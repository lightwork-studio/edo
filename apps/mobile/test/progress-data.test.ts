import { createDiaryItem, type Food, type WeighIn } from "@edo/core";
import { expect, it } from "vitest";
import { readAmount } from "../src/diary-view.ts";
import {
  displayWeightDelta,
  latestWeightReadings,
  prepareWeighIn,
  progressSummary,
  validWeighInDay,
  weightPoints,
  weightWindowStart,
} from "../src/progress-data.ts";
import { progressMacroLayout } from "../src/progress-layout.ts";

const today = "2026-11-27";

it("keeps fitting macro columns and scales stacked readings inside the safe area", () => {
  const regular = {
    width: 390,
    fontScale: 1,
    horizontalInset: 0,
    locale: "en-GB",
    macroCount: 3,
    fiberEnabled: true,
  };
  expect(progressMacroLayout(regular)).toMatchObject({ stacked: false, separateFiber: false });
  expect(progressMacroLayout({ ...regular, width: 370 })).toMatchObject({
    stacked: false,
    separateFiber: true,
  });
  expect(progressMacroLayout({ ...regular, width: 370, fiberEnabled: false })).toMatchObject({
    stacked: false,
    separateFiber: false,
  });
  expect(progressMacroLayout({ ...regular, fontScale: 1.2, fiberEnabled: false }).stacked).toBe(
    false,
  );
  expect(progressMacroLayout({ ...regular, width: 375, fontScale: 1.353 })).toMatchObject({
    stacked: false,
    separateFiber: true,
    ringSize: 82,
  });
  expect(progressMacroLayout({ ...regular, horizontalInset: 88 }).stacked).toBe(true);
  expect(
    progressMacroLayout({ ...regular, width: 320, fontScale: 2, locale: "de-DE" }),
  ).toMatchObject({
    stacked: true,
    separateFiber: false,
    ringSize: 120,
  });
  expect(progressMacroLayout({ ...regular, width: 768, fontScale: 2 })).toMatchObject({
    stacked: false,
    separateFiber: false,
    ringSize: 120,
  });
});

const calculatedEarlier = "2026-11-25";
const changedDay = "2026-11-26";
const food: Food = {
  id: { provider: "bls", sourceId: "synthetic-food" },
  name: "Synthetic grain",
  release: "fixture",
  preparation: "raw",
  nutrition: {
    basis: "per-100-g",
    nutrients: { kcal: 80, proteinG: 10, availableCarbohydratesG: 12, fatG: 2, fiberG: null },
  },
};

it("shows the sign of a measured weight change at its displayed precision", () => {
  expect(displayWeightDelta(78.7, 78.5, "en-US")).toBe("+0.2");
  expect(displayWeightDelta(78.4, 78.5, "de-DE")).toBe("−0,1");
  expect(displayWeightDelta(78.51, 78.5, "en-US")).toBe("±0.0");
  expect(displayWeightDelta(78.49, 78.5, "de-DE")).toBe("±0,0");
  expect(displayWeightDelta(78.45, 78.4, "en-US")).toBe("+0.1");
  expect(displayWeightDelta(78.4, 78.45, "de-DE")).toBe("−0,1");
  expect(displayWeightDelta(78.46, 78.44, "en-US")).toBe("+0.1");
});

it("prepares the exact localized entry and keeps its identity during a retry", () => {
  const recordedAt = new Date(2026, 10, 28, 23, 59);
  const retriedAt = new Date(2026, 10, 29, 0, 1);
  const kg = readAmount("78,46");
  const { entry } = prepareWeighIn("draft", "2026-11-28", kg, recordedAt);

  expect(entry).toEqual({
    id: "draft",
    localDay: "2026-11-28",
    occurredAt: recordedAt.getTime(),
    kg: 78.46,
  });
  expect(prepareWeighIn("draft", "2026-11-28", kg, retriedAt, entry).entry).toBe(entry);
  expect(prepareWeighIn("draft", "2026-11-29", kg, recordedAt)).toEqual({
    entry: null,
    error: "day",
  });
  expect(prepareWeighIn("draft", "2026-11-28", readAmount("0"), recordedAt)).toEqual({
    entry: null,
    error: "weight",
  });
});

it("plots the latest measurement per day and leaves gaps in the moving average", () => {
  const weights: WeighIn[] = [
    { id: "first", localDay: "2026-11-20", occurredAt: 1, kg: 80 },
    { id: "earlier", localDay: "2026-11-23", occurredAt: 2, kg: 90 },
    { id: "newer", localDay: "2026-11-23", occurredAt: 3, kg: 82 },
  ];
  const points = weightPoints(today, 7, weights);
  expect(points[0]).toEqual({ day: "2026-11-21", measured: null, averageKg: null });
  expect(points[2]).toEqual({ day: "2026-11-23", measured: weights[2], averageKg: 81 });
  expect(points[3]).toEqual({ day: "2026-11-24", measured: null, averageKg: 81 });
  expect(points.at(-1)).toEqual({ day: today, measured: null, averageKg: null });
});

it("uses historical targets and excludes incomplete today from completed-day summaries", () => {
  const diary: Parameters<typeof progressSummary>[0] = {
    listMeals(day) {
      if (day === "2026-11-24") return [{ id: "empty", localDay: day, occurredAt: 0, items: [] }];
      if (![calculatedEarlier, changedDay, today].includes(day)) return [];
      const missingProtein = {
        ...food,
        nutrition: {
          ...food.nutrition,
          nutrients: { ...food.nutrition.nutrients, proteinG: null },
        },
      };
      return [
        {
          id: day,
          localDay: day,
          occurredAt: 0,
          items: [
            createDiaryItem(day, day === changedDay ? missingProtein : food, {
              amount: day === today ? 200 : 100,
              unit: "g",
            }),
          ],
        },
      ];
    },
    listWeighIns: () => [],
    listDailyNutrition: () => [],
    nutritionTargetAt(day) {
      const earlier = day < changedDay;
      return {
        id: earlier ? "earlier-target" : "later-target",
        effectiveDay: earlier ? calculatedEarlier : changedDay,
        configuredAt: 0,
        mode: "manual",
        target: {
          kcal: day === today ? 300 : earlier ? 100 : 120,
          proteinG: earlier ? 9 : 20,
          availableCarbohydratesG: 10,
          fatG: 2,
        },
      };
    },
  };
  const summary = progressSummary(diary, today, 7);
  expect(summary.days.at(-1)?.nutrition?.kcal).toBe(160);
  expect(summary.completedDays).toBe(2);
  expect(summary.averageCalories).toBe(80);
  expect(summary.calorieOverTargetDays).toBe(0);
  expect(summary.averageMacros).toEqual({ proteinG: null, availableCarbohydratesG: 12, fatG: 2 });
  expect(summary.averageTargets).toEqual({
    kcal: 110,
    proteinG: 14.5,
    availableCarbohydratesG: 10,
    fatG: 2,
  });
  expect(summary.proteinTargetDays).toBe(1);
  expect(summary.proteinHits).toBe(1);
  const missingTarget = progressSummary(
    {
      ...diary,
      nutritionTargetAt: (day) => (day === calculatedEarlier ? null : diary.nutritionTargetAt(day)),
    },
    today,
    30,
  );
  expect(missingTarget.completedDays).toBe(2);
  expect(missingTarget.averageCalories).toBe(80);
  expect(missingTarget.averageTargets).toEqual({
    kcal: null,
    proteinG: null,
    availableCarbohydratesG: null,
    fatG: null,
  });
});

it("counts only completed calorie days that exceed their displayed historical target", () => {
  const entries: Record<string, { kcal: number | null; target: number | null } | undefined> = {
    "2026-11-21": { kcal: null, target: 100 },
    "2026-11-22": { kcal: 119.4, target: 100.4 },
    "2026-11-23": { kcal: 80.4, target: 80.2 },
    "2026-11-24": { kcal: 150, target: null },
    "2026-11-25": { kcal: 100.6, target: 100.2 },
    "2026-11-27": { kcal: 200, target: 1 },
  };
  const diary: Parameters<typeof progressSummary>[0] = {
    listMeals(day) {
      const entry = entries[day];
      if (!entry) return [];
      const item = createDiaryItem(
        day,
        {
          ...food,
          nutrition: {
            ...food.nutrition,
            nutrients: { ...food.nutrition.nutrients, kcal: entry.kcal },
          },
        },
        { amount: 100, unit: "g" },
      );
      return [{ id: day, localDay: day, occurredAt: 0, items: [item] }];
    },
    listWeighIns: () => [],
    listDailyNutrition: () => [],
    nutritionTargetAt(day) {
      const kcal = entries[day]?.target ?? null;
      if (kcal === null) return null;
      return {
        id: day,
        effectiveDay: day,
        configuredAt: 0,
        mode: "manual",
        target: { kcal, proteinG: 0, availableCarbohydratesG: 0, fatG: 0 },
      };
    },
  };

  const summary = progressSummary(diary, today, 7);
  expect(summary.days.map(({ overTargetKcal }) => overTargetKcal)).toEqual([
    null,
    19,
    0,
    null,
    1,
    null,
    null,
  ]);
  expect(summary.calorieOverTargetDays).toBe(2);

  const unavailable = progressSummary({ ...diary, nutritionTargetAt: () => null }, today, 7);
  expect(unavailable.calorieOverTargetDays).toBeNull();
});

it("uses the previous 28 calendar days for macros without moving the calorie week", () => {
  const oldest = "2026-10-30";
  const fiberFood: Food = {
    ...food,
    nutrition: { ...food.nutrition, nutrients: { ...food.nutrition.nutrients, fiberG: 8 } },
  };
  const requested: [string, string][] = [];
  const diary: Parameters<typeof progressSummary>[0] = {
    listMeals(day) {
      if (![changedDay, today].includes(day)) return [];
      const amount = day === today ? 200 : 100;
      return [
        {
          id: day,
          localDay: day,
          occurredAt: 0,
          items: [createDiaryItem(day, fiberFood, { amount, unit: "g" })],
        },
      ];
    },
    listWeighIns: () => [],
    listDailyNutrition(from, through) {
      requested.push([from, through]);
      return [
        {
          day: oldest,
          nutrition: {
            kcal: 180,
            proteinG: 20,
            availableCarbohydratesG: 20,
            fatG: 6,
            fiberG: null,
          },
          fiber: { total: 16, unknown: 1 },
        },
      ];
    },
    nutritionTargetAt(day) {
      return {
        id: day,
        effectiveDay: day,
        configuredAt: 0,
        mode: "manual",
        target: {
          kcal: day === oldest ? 130 : 100,
          proteinG: day === oldest ? 25 : 15,
          availableCarbohydratesG: 10,
          fatG: 5,
        },
      };
    },
  };

  const summary = progressSummary(diary, today, 90);
  expect(requested).toEqual([[oldest, "2026-11-20"]]);
  expect(summary.completedDays).toBe(1);
  expect(summary.averageCalories).toBe(80);
  expect(summary.calorieOverTargetDays).toBe(0);
  expect(summary.averageTargets).toEqual({
    kcal: 100,
    proteinG: 20,
    availableCarbohydratesG: 10,
    fatG: 5,
  });
  expect(summary.averageMacros).toEqual({ proteinG: 15, availableCarbohydratesG: 16, fatG: 4 });
  expect(summary.averageFiber).toEqual({ grams: 12, unknown: 1 });
  expect(summary.proteinHits).toBe(0);
  expect(summary.proteinTargetDays).toBe(2);
  expect(summary.macroHistoryUnavailable).toBe(false);

  const unavailable = progressSummary(
    {
      ...diary,
      listDailyNutrition() {
        throw new Error("Older recorded nutrition cannot be read");
      },
    },
    today,
    7,
  );
  expect(unavailable.macroHistoryUnavailable).toBe(true);
  expect(unavailable.averageCalories).toBe(80);
  expect(unavailable.averageTargets.kcal).toBe(100);
  expect(unavailable.averageFiber).toBeNull();
  expect(unavailable.averageMacros).toEqual({
    proteinG: null,
    availableCarbohydratesG: null,
    fatG: null,
  });
});

it("validates a recorded calendar day without converting through the device time zone", () => {
  expect(validWeighInDay(" 2024-02-29 ", today)).toBe("2024-02-29");
  expect(validWeighInDay("2026-02-29", today)).toBeNull();
  expect(validWeighInDay("2026-11-28", today)).toBeNull();
  expect(weightWindowStart("2026-08-01", 7)).toBe("2026-07-26");
  expect(weightWindowStart("0000-01-01", 7)).toBe("0000-01-01");
});

it("keeps a reading visible after crossing the date line without moving today's trend", () => {
  const earlier: WeighIn = {
    id: "earlier",
    localDay: "2026-11-26",
    occurredAt: Date.parse("2026-11-26T08:00:00Z"),
    kg: 82,
  };
  const prior: WeighIn = {
    id: "prior",
    localDay: today,
    occurredAt: Date.parse("2026-11-27T08:00:00Z"),
    kg: 80,
  };
  const afterTravel: WeighIn = {
    id: "captured-in-an-eastern-zone",
    localDay: "2026-11-29",
    occurredAt: Date.parse("2026-11-28T10:30:00Z"),
    kg: 78,
  };
  const summary = progressSummary(
    {
      listMeals: () => [],
      listDailyNutrition: () => [],
      listWeighIns: (from, through) =>
        [earlier, prior, afterTravel].filter(
          (record) => record.localDay >= from && record.localDay <= through,
        ),
      nutritionTargetAt: () => null,
    },
    today,
    7,
  );
  expect(summary.latestWeight).toEqual(afterTravel);
  expect(summary.points.at(-1)).toEqual({ day: today, measured: prior, averageKg: 81 });
  const recordedLater = {
    ...prior,
    id: "after-travel",
    occurredAt: Date.parse("2026-11-28T10:45:00Z"),
    kg: 79,
  };
  expect(latestWeightReadings([earlier, prior, recordedLater, afterTravel])).toEqual([
    recordedLater,
    afterTravel,
    prior,
    earlier,
  ]);
});
