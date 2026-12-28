import { launchImageLibraryAsync } from "expo-image-picker";
import type { Screenshot } from "./report-problem-screen";

/** Lets the user pick one image for a problem report. Resolves to null when they cancel. */
export async function pickScreenshot(): Promise<Screenshot | null> {
  const result = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    base64: true,
    exif: false,
    // The base64 data is always a JPEG the picker encodes anew from the decoded picture, on iOS
    // from a UIImage and on Android from a Bitmap, so the photo's metadata (EXIF, location) stays
    // behind. Live Photos would keep their original data, but only with mediaTypes "livePhotos".
    quality: 0.7,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset?.base64) return null;
  return { uri: asset.uri, base64: asset.base64 };
}
