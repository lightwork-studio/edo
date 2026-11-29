import { File, Paths } from "expo-file-system";
import { parseFiberPreference, serializeFiberPreference } from "./fiber.ts";

// Device-only settings live outside the diary, so they are neither synced nor archived.
const preferenceFile = "edo-fiber-goal.json";
const stagedFile = `${preferenceFile}.partial`;

export function loadFiberGoal(): number | null {
  try {
    const saved = new File(Paths.document, preferenceFile);
    if (saved.exists) return parseFiberPreference(saved.textSync());
    // Moving over the saved file removes it first. A complete staged copy outlives that gap.
    const staged = new File(Paths.document, stagedFile);
    return staged.exists ? parseFiberPreference(staged.textSync()) : null;
  } catch {
    return null;
  }
}

export async function saveFiberGoal(goal: number | null): Promise<void> {
  const contents = serializeFiberPreference(goal);
  const staged = new File(Paths.document, stagedFile);
  if (staged.exists) staged.delete();
  staged.create();
  await staged.write(contents);
  await staged.move(new File(Paths.document, preferenceFile), { overwrite: true });
}
