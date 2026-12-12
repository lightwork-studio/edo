import { expect, test } from "vitest";
import { searchEnergyCaption } from "../src/search-energy";
import { strings } from "../src/strings";

test("shows the actual remaining daily energy in the device's locale", () => {
  expect(searchEnergyCaption(1064, 2150, "en-US", strings.en)).toBe("1,086 kcal left today");
  expect(searchEnergyCaption(1064, 2150, "de-DE", strings.de)).toBe("Heute noch 1.086 kcal");
  expect(searchEnergyCaption(0, 2150, "en-US", strings.en)).toBe("2,150 kcal left today");
});

test("agrees with Today's whole-kcal amounts at and above the target", () => {
  expect(searchEnergyCaption(2150.49, 2150, "en-US", strings.en)).toBe("0 kcal left today");
  expect(searchEnergyCaption(2150.5, 2150, "en-US", strings.en)).toBe("1 kcal over today's goal");
  expect(searchEnergyCaption(2240, 2150, "de-DE", strings.de)).toBe("Heute 90 kcal über dem Ziel");
});

test("omits the energy caption when a target or captured total is unavailable", () => {
  expect(searchEnergyCaption(null, 2150, "de-DE", strings.de)).toBeNull();
  expect(searchEnergyCaption(1000, null, "en-US", strings.en)).toBeNull();
});
