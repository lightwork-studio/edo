import type { DailyNutritionTarget } from "@edo/core";
import type { NutritionTargetRecord } from "@edo/storage";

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
