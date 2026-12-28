import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { expect, test } from "vitest";

const require = createRequire(import.meta.url);
const app = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8")).expo as {
  plugins: (string | [string, Record<string, unknown>])[];
  locales: { de: { ios: Record<string, string> } };
};

type Config = {
  name: string;
  slug: string;
  android?: { permissions?: string[]; blockedPermissions?: string[] };
  _internal?: Record<string, unknown>;
};
type Plugin = (config: Config, props?: Record<string, unknown>) => Config;

function pluginOptions(name: string) {
  const plugin = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === name);
  return (plugin as [string, Record<string, unknown>] | undefined)?.[1];
}

const ourPicker = require("../plugins/image-picker.js") as Plugin;
// What Expo applies by itself to an installed expo-image-picker without its own entry.
const packagePicker = (require("expo-image-picker/app.plugin.js") as { default: Plugin }).default;

test("the screenshot picker explains photo access in English and German", () => {
  expect(
    app.plugins.some((entry) => Array.isArray(entry) && entry[0] === "expo-image-picker"),
  ).toBe(false);
  expect(pluginOptions("./plugins/image-picker.js")?.photosPermission).toEqual(
    expect.stringMatching(/\S/),
  );
  expect(app.locales.de.ios.NSPhotoLibraryUsageDescription).toEqual(expect.stringMatching(/\S/));
});

test("the screenshot picker adds or blocks no Android permission", () => {
  const options = pluginOptions("./plugins/image-picker.js");
  const config = packagePicker(ourPicker({ name: "Edo", slug: "edo" }, options));
  // Speech logging needs RECORD_AUDIO and the barcode scanner CAMERA, and neither is the picker's.
  expect(config.android?.permissions ?? []).toEqual([]);
  expect(config.android?.blockedPermissions ?? []).toEqual([]);
  // Without ours, the package's plugin would add RECORD_AUDIO.
  expect(packagePicker({ name: "Edo", slug: "edo" }).android?.permissions).toContain(
    "android.permission.RECORD_AUDIO",
  );
});

test("no native build uploads to Sentry by itself", () => {
  // Builds have no Sentry token; Preflight's publish job uploads the maps.
  expect(pluginOptions("@sentry/react-native/expo")).toMatchObject({ disableAutoUpload: true });
});
