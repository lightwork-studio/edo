import { File, Paths } from "expo-file-system";

export const journalTables = [
  "edo_sync_attempt_observations",
  "edo_sync_binding",
  "edo_sync_meal_projections",
  "edo_sync_outbox",
  "edo_sync_receipts",
  "edo_sync_remote",
  "edo_sync_staged_meal_claims",
  "edo_sync_submission_ids",
  "edo_sync_weigh_in_projections",
];

let interrupt = false;

export function enableInterruption() {
  interrupt = true;
}

export function recoveryMarker(name: string) {
  return new File(Paths.document, `edo-recovery-${name}`);
}

export function publishRecoveryMarker(name: string, text = "ok") {
  const staged = recoveryMarker(`${name}.partial`);
  staged.create({ overwrite: true });
  staged.writeSync(text);
  staged.moveSync(recoveryMarker(name), { overwrite: true });
}

export async function pauseBeforeBackupPublication(stagedName: string) {
  if (!interrupt) return;
  publishRecoveryMarker("parked", stagedName);
  // The host terminates the process before the staged backup can be renamed.
  await new Promise<never>((_resolve, reject) => {
    setTimeout(
      () => reject(new Error("The host did not terminate the interrupted backup")),
      60_000,
    );
  });
}
