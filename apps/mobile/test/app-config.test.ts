import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { expect, test } from "vitest";

const app = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8")).expo as {
  plugins: (string | [string, Record<string, unknown>])[];
  locales: { de: { ios: Record<string, string> } };
};

function pluginOptions(name: string) {
  const plugin = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === name);
  return (plugin as [string, Record<string, unknown>] | undefined)?.[1];
}

test("the image picker leaves the camera to the barcode scanner", () => {
  const options = pluginOptions("expo-image-picker");
  // false would block android.permission.CAMERA in the merged manifest, and the scanner with it.
  expect(options).not.toHaveProperty("cameraPermission");
  // Its native code asks for photo library access, which App Store uploads must explain.
  expect(options?.photosPermission).toEqual(expect.stringMatching(/\S/));
  expect(app.locales.de.ios.NSPhotoLibraryUsageDescription).toEqual(expect.stringMatching(/\S/));
});

test("no native build uploads to Sentry by itself", () => {
  // Builds have no Sentry token; Preflight's publish job uploads the maps.
  expect(pluginOptions("@sentry/react-native/expo")).toMatchObject({ disableAutoUpload: true });
});
