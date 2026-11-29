import { roundNutritionForDisplay } from "@edo/core";
import { expect, test } from "vitest";
import { targetAmountStatus, targetOverflow } from "../src/food-detail-impact";
import { strings } from "../src/strings";

test("continues the target ring past a full lap when the proposed portion crosses it", () => {
  const energy = targetOverflow(1580, 2444, 2150);
  expect(energy?.fraction).toBeCloseTo(294 / 2150);
  expect(energy?.baseline).toBe(0);
  const carbs = targetOverflow(192, 272, 230);
  expect(carbs?.fraction).toBeCloseTo(42 / 230);
  expect(carbs?.baseline).toBe(0);
  expect(targetOverflow(96, 128, 150)).toBeUndefined();
  expect(targetOverflow(90, 100, 100)).toBeUndefined();
});

test("dims retained overflow and bounds the graphic to one second lap", () => {
  const after = targetOverflow(120, 150, 100);
  expect(after?.fraction).toBeCloseTo(0.5);
  expect(after?.baseline).toBeCloseTo(0.2);
  const unknown = targetOverflow(120, null, 100);
  expect(unknown?.fraction).toBeCloseTo(0.2);
  expect(unknown?.baseline).toBe(unknown?.fraction);
  const reduced = targetOverflow(120, 110, 100);
  expect(reduced?.fraction).toBeCloseTo(0.1);
  expect(reduced?.baseline).toBe(reduced?.fraction);
  expect(targetOverflow(140, 90, 100)).toBeUndefined();
  expect(targetOverflow(0, 200, 100)).toEqual({ fraction: 1, baseline: 0 });
  expect(targetOverflow(300, 500, 100)).toEqual({ fraction: 1, baseline: 1 });
  expect(targetOverflow(0, Number.MAX_VALUE, 0.1)).toEqual({ fraction: 1, baseline: 0 });
});

test("omits the overflow arc when the displayed total is equal to the displayed goal", () => {
  const roundedProtein = (proteinG: number) =>
    roundNutritionForDisplay({
      kcal: null,
      proteinG,
      availableCarbohydratesG: null,
      fatG: null,
      fiberG: null,
    }).proteinG;
  for (const [rawGoal, rawTotal] of [
    [0.1, 0.14],
    [0.02, 0.045],
  ] as const) {
    const goal = roundedProtein(rawGoal);
    const total = roundedProtein(rawTotal);
    expect(targetAmountStatus(total, goal, "g", "en-US", strings.en)).toEqual({
      over: false,
      text: "0 g left",
    });
    expect(targetOverflow(0, total, goal)).toBeUndefined();
  }
  expect(targetOverflow(0, 12, 0)).toBeUndefined();
});

test("uses localized balances and leaves unknown nutrition and missing targets blank", () => {
  expect(targetAmountStatus(2444, 2150, "kcal", "en-US", strings.en)).toEqual({
    over: true,
    text: "294 kcal over",
  });
  expect(targetAmountStatus(128, 150, "g", "en-US", strings.en)).toEqual({
    over: false,
    text: "22 g left",
  });
  expect(targetAmountStatus(272.5, 230, "g", "de-DE", strings.de)).toEqual({
    over: true,
    text: "42,5 g darüber",
  });
  expect(targetAmountStatus(0, 0, "g", "en-US", strings.en)).toEqual({
    over: false,
    text: "0 g left",
  });
  expect(targetAmountStatus(12, 0, "g", "en-US", strings.en)).toEqual({
    over: true,
    text: "12 g over",
  });
  expect(targetAmountStatus(null, 10, "g", "en-US", strings.en)).toBeNull();
  expect(targetAmountStatus(5, null, "g", "de-DE", strings.de)).toBeNull();
});
