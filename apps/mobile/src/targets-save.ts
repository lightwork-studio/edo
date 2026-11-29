import type { DailyNutritionTarget } from "@edo/core";
import type { NutritionTargetRecord } from "@edo/storage";
import type { TargetsDraft } from "./targets-form.ts";

function sameTarget(left: DailyNutritionTarget | null, right: DailyNutritionTarget): boolean {
  return (
    left !== null &&
    left.kcal === right.kcal &&
    left.proteinG === right.proteinG &&
    left.fatG === right.fatG &&
    left.availableCarbohydratesG === right.availableCarbohydratesG
  );
}

function sameDraft(left: TargetsDraft, right: TargetsDraft): boolean {
  const keys = Object.keys(left) as (keyof TargetsDraft)[];
  return keys.every((key) => left[key] === right[key]);
}

/**
 * Save a nutrition target revision only when the target would change. Without a saved target, an
 * untouched form still saves when there is no fibre change, so its validation errors show.
 */
export function targetNeedsRevision({
  current,
  initialDraft,
  draft,
  target,
  fiberChanged,
}: {
  readonly current: NutritionTargetRecord | null;
  readonly initialDraft: TargetsDraft;
  readonly draft: TargetsDraft;
  readonly target: DailyNutritionTarget | null;
  readonly fiberChanged: boolean;
}): boolean {
  if (current) return draft.mode !== current.mode || !sameTarget(target, current.target);
  return !sameDraft(draft, initialDraft) || !fiberChanged;
}

export interface TargetSettingsStore {
  /** Persist the device fibre preference and apply it once the write succeeds. */
  saveFiberGoal(goal: number | null): Promise<void>;
  saveTarget(mode: NutritionTargetRecord["mode"], target: DailyNutritionTarget): void;
}

/**
 * Write the fibre preference before the target revision. A retry after a failed target write
 * then sees the applied preference and inserts the target revision only once.
 */
export async function saveTargetSettings(
  change: {
    readonly mode: NutritionTargetRecord["mode"];
    readonly target: DailyNutritionTarget | null;
    readonly fiberGoal: number | null;
  },
  savedFiberGoal: number | null,
  store: TargetSettingsStore,
): Promise<void> {
  if (change.fiberGoal !== savedFiberGoal) await store.saveFiberGoal(change.fiberGoal);
  if (change.target !== null) store.saveTarget(change.mode, change.target);
}
