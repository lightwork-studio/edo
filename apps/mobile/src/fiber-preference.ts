import { File, Paths } from "expo-file-system";
import { parseFiberPreference, serializeFiberPreference } from "./fiber.ts";

// Device-only settings live outside the diary, so they are neither synced nor archived.
const preferenceFile = "edo-fiber-goal.json";
const stagedFile = `${preferenceFile}.partial`;

// Moving a File changes its URI, so every step opens the fixed paths again.
const savedPreference = () => new File(Paths.document, preferenceFile);
const stagedPreference = () => new File(Paths.document, stagedFile);

export function loadFiberGoal(): number | null {
  try {
    const saved = savedPreference();
    if (saved.exists) return parseFiberPreference(saved.textSync());
    // Moving over the saved file removes it first. A complete staged copy outlives that gap.
    const staged = stagedPreference();
    return staged.exists ? parseFiberPreference(staged.textSync()) : null;
  } catch {
    return null;
  }
}

export async function saveFiberGoal(goal: number | null): Promise<void> {
  const contents = serializeFiberPreference(goal);
  // Finish an interrupted replacement before the staged copy is reused.
  const interrupted = stagedPreference();
  if (
    !savedPreference().exists &&
    interrupted.exists &&
    parseFiberPreference(interrupted.textSync()) !== null
  ) {
    await interrupted.move(savedPreference(), { overwrite: false });
  }
  const staged = stagedPreference();
  if (staged.exists) staged.delete();
  staged.create();
  await staged.write(contents);
  await staged.move(savedPreference(), { overwrite: true });
}
