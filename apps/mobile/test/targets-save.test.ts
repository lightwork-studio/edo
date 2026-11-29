import type { DailyNutritionTarget } from "@edo/core";
import { expect, test } from "vitest";
import { saveTargetSettings, type TargetSettingsStore } from "../src/targets-save.ts";

const target: DailyNutritionTarget = {
  kcal: 2000,
  proteinG: 120,
  fatG: 70,
  availableCarbohydratesG: 222.5,
};

function store(failures: { fiber?: boolean; target?: boolean } = {}) {
  const calls: string[] = [];
  let appliedFiberGoal: number | null = null;
  const settings: TargetSettingsStore = {
    async saveFiberGoal(goal) {
      calls.push(`fiber:${goal}`);
      if (failures.fiber) throw new Error("Disk full");
      appliedFiberGoal = goal;
    },
    saveTarget(mode, saved) {
      calls.push(`target:${mode}:${saved.kcal}`);
      if (failures.target) throw new Error("Diary busy");
    },
  };
  return { settings, calls, applied: () => appliedFiberGoal };
}

test("a fibre-only change adds no target revision and an unchanged goal is not rewritten", async () => {
  const only = store();
  await saveTargetSettings({ mode: "manual", target: null, fiberGoal: 30 }, null, only.settings);
  expect(only.calls).toEqual(["fiber:30"]);

  const unchanged = store();
  await saveTargetSettings({ mode: "manual", target, fiberGoal: 30 }, 30, unchanged.settings);
  expect(unchanged.calls).toEqual(["target:manual:2000"]);
});

test("a failed fibre write saves no target revision", async () => {
  const failing = store({ fiber: true });
  await expect(
    saveTargetSettings({ mode: "calculated", target, fiberGoal: 25 }, null, failing.settings),
  ).rejects.toThrow("Disk full");
  expect(failing.calls).toEqual(["fiber:25"]);
});

test("a retry after a failed target write inserts the revision once", async () => {
  const first = store({ target: true });
  await expect(
    saveTargetSettings({ mode: "manual", target, fiberGoal: 30 }, null, first.settings),
  ).rejects.toThrow("Diary busy");
  expect(first.applied()).toBe(30);

  const retry = store();
  await saveTargetSettings(
    { mode: "manual", target, fiberGoal: 30 },
    first.applied(),
    retry.settings,
  );
  expect(retry.calls).toEqual(["target:manual:2000"]);
});
