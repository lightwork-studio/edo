import { File, Paths } from "expo-file-system";
import { parseFiberPreference, serializeFiberPreference } from "./fiber.ts";

// Device-only settings live outside the diary, so they are neither synced nor archived.
const preferenceFile = "edo-fiber-goal.json";

export function loadFiberGoal(): number | null {
  try {
    const file = new File(Paths.document, preferenceFile);
    return file.exists ? parseFiberPreference(file.textSync()) : null;
  } catch {
    return null;
  }
}

export async function saveFiberGoal(goal: number | null): Promise<void> {
  const contents = serializeFiberPreference(goal);
  const file = new File(Paths.document, preferenceFile);
  if (!file.exists) file.create();
  await file.write(contents);
}
