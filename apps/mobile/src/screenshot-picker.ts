import { launchImageLibraryAsync } from "expo-image-picker";
import type { Screenshot } from "./report-problem-screen";

/** Lets the user pick one image for a problem report. Resolves to null when they cancel. */
export async function pickScreenshot(): Promise<Screenshot | null> {
  const result = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    base64: true,
    exif: false,
    // Re-encoded smaller, which also leaves the original's metadata behind.
    quality: 0.7,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset?.base64) return null;
  return {
    uri: asset.uri,
    base64: asset.base64,
    mimeType: asset.mimeType === "image/png" ? "image/png" : "image/jpeg",
  };
}
