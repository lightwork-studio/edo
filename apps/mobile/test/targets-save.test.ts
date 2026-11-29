import type { DailyNutritionTarget } from "@edo/core";
import type { NutritionTargetRecord } from "@edo/storage";
import { expect, test } from "vitest";
import { previewTarget, type TargetsDraft } from "../src/targets-form.ts";
import {
  saveTargetSettings,
  type TargetSettingsStore,
  targetNeedsRevision,
} from "../src/targets-save.ts";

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

test("a retry after a failed target write skips the fibre goal it already applied", async () => {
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

const emptyDraft: TargetsDraft = {
  mode: "calculated",
  kcal: "",
  savedCalculatedKcal: null,
  weight: "",
  height: "",
  age: "",
  coefficient: null,
  activity: "",
  adjustment: "",
  protein: "",
  fat: "",
};

const saved: NutritionTargetRecord = {
  id: "saved-target",
  effectiveDay: "2026-11-20",
  configuredAt: 0,
  mode: "manual",
  target: { kcal: 2000, proteinG: 120, fatG: 70, availableCarbohydratesG: 222.5 },
};
const savedDraft: TargetsDraft = {
  ...emptyDraft,
  mode: "manual",
  kcal: "2000",
  protein: "120",
  fat: "70",
};

function needsRevision(
  current: NutritionTargetRecord | null,
  initialDraft: TargetsDraft,
  draft: TargetsDraft,
  fiberChanged: boolean,
) {
  const { target } = previewTarget(draft);
  return targetNeedsRevision({ current, initialDraft, draft, target, fiberChanged });
}

test("keeps the saved target revision when only fibre or a reverted field changes", () => {
  expect(needsRevision(saved, savedDraft, savedDraft, true)).toBe(false);
  expect(needsRevision(saved, savedDraft, savedDraft, false)).toBe(false);
  // Retyping a value in another form leaves the target unchanged.
  expect(needsRevision(saved, savedDraft, { ...savedDraft, protein: "120,0" }, true)).toBe(false);
  expect(needsRevision(saved, savedDraft, { ...savedDraft, protein: "130" }, true)).toBe(true);
  expect(needsRevision(saved, savedDraft, { ...savedDraft, mode: "calculated" }, true)).toBe(true);
  // A broken field is an edit, so the form's validation error shows.
  expect(needsRevision(saved, savedDraft, { ...savedDraft, kcal: "" }, true)).toBe(true);
});

test("lets a user without a target save a fibre goal alone", () => {
  expect(needsRevision(null, emptyDraft, emptyDraft, true)).toBe(false);
  // Switching modes and back restores the starting form.
  const switched = { ...emptyDraft, mode: "manual" as const };
  expect(needsRevision(null, emptyDraft, { ...switched, mode: "calculated" }, true)).toBe(false);
  expect(needsRevision(null, emptyDraft, switched, true)).toBe(true);
  // Without a fibre change, Save still validates the empty target form.
  expect(needsRevision(null, emptyDraft, emptyDraft, false)).toBe(true);
  expect(needsRevision(null, emptyDraft, { ...emptyDraft, kcal: "1800" }, true)).toBe(true);
});

test("keeps a saved calculated target when the mode is switched away and back", () => {
  const calculated: NutritionTargetRecord = { ...saved, mode: "calculated" };
  const opened: TargetsDraft = {
    ...emptyDraft,
    mode: "calculated",
    kcal: "2000",
    savedCalculatedKcal: 2000,
    protein: "120",
    fat: "70",
  };
  const toManual = { ...opened, mode: "manual" as const };
  expect(needsRevision(calculated, opened, toManual, true)).toBe(true);
  expect(needsRevision(calculated, opened, { ...toManual, mode: "calculated" }, true)).toBe(false);
});
