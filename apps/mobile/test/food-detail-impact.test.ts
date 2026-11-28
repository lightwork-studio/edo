import { expect, test } from "vitest";
import { targetAmountStatus, targetOverflow } from "../src/food-detail-impact";
import { strings } from "../src/strings";

test("continues the target ring past a full lap when the proposed portion crosses it", () => {
  const energy = targetOverflow(1580 / 2150, 2444 / 2150);
  expect(energy?.fraction).toBeCloseTo(294 / 2150);
  expect(energy?.baseline).toBe(0);
  const carbs = targetOverflow(192 / 230, 272 / 230);
  expect(carbs?.fraction).toBeCloseTo(42 / 230);
  expect(carbs?.baseline).toBe(0);
  expect(targetOverflow(96 / 150, 128 / 150)).toBeUndefined();
  expect(targetOverflow(0.9, 1)).toBeUndefined();
});

test("dims retained overflow and bounds the graphic to one second lap", () => {
  const after = targetOverflow(1.2, 1.5);
  expect(after?.fraction).toBeCloseTo(0.5);
  expect(after?.baseline).toBeCloseTo(0.2);
  const unknown = targetOverflow(1.2, null);
  expect(unknown?.fraction).toBeCloseTo(0.2);
  expect(unknown?.baseline).toBe(unknown?.fraction);
  const reduced = targetOverflow(1.2, 1.1);
  expect(reduced?.fraction).toBeCloseTo(0.1);
  expect(reduced?.baseline).toBe(reduced?.fraction);
  expect(targetOverflow(1.4, 0.9)).toBeUndefined();
  expect(targetOverflow(3, 5)).toEqual({ fraction: 1, baseline: 1 });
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
