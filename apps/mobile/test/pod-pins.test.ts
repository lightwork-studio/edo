import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { URL } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vitest";
import { podPinProblems } from "../scripts/pod-pins.mts";

type Pin = { version: string; git: string; commit: string; subspecs?: string[] };
const require = createRequire(import.meta.url);
const plugin = require("../plugins/pinned-pods.js") as {
  PINNED_PODS: Record<string, Pin>;
  pinPods: (podfile: string, pins?: Record<string, Pin>) => string;
};
const resolve = require("../app.config.js") as (input: { config: object }) => {
  plugins?: unknown[];
};
const { expo: base } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));

const zxing = "https://github.com/zxingify/zxingify-objc.git";
const zxingCommit = "510db5f6ed293bf2f9e1905d3b8268c502f3fb55";
const reachability = "https://github.com/ashleymills/Reachability.swift.git";
const reachabilityCommit = "21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6";

/** The iOS Podfile `expo prebuild` starts from: the template the installed expo package ships. */
function templatePodfile(): string {
  const expo = dirname(require.resolve("expo/package.json"));
  const tar = gunzipSync(readFileSync(join(expo, "template.tgz")));
  for (let at = 0; at + 512 <= tar.length; ) {
    const field = (start: number, length: number) =>
      tar
        .subarray(at + start, at + start + length)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    const prefix = field(345, 155);
    const name = `${prefix}${prefix ? "/" : ""}${field(0, 100)}`;
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    if (name.endsWith("ios/Podfile")) {
      return tar.subarray(at + 512, at + 512 + size).toString("utf8");
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("expo/template.tgz has no ios/Podfile");
}

// A block the plugin added, with its own lines' ends.
const block = (id: string) =>
  new RegExp(`[ \\t]*# >>> plugins/pinned-pods\\.js: ${id}\\n[\\s\\S]*?# <<< [^\\n]*: ${id}\\n`);

afterEach(() => vi.unstubAllEnvs());

test("the plugin pins each pod to its release's commit inside the app target of Expo's Podfile", () => {
  const template = templatePodfile();
  const podfile = plugin.pinPods(template);
  const target = podfile.slice(podfile.indexOf("target 'HelloWorld' do"));
  expect(target).toContain(
    [
      "  use_expo_modules!",
      "  # >>> plugins/pinned-pods.js: pins",
      `  pod 'ZXingObjC/OneD', :git => '${zxing}', :commit => '${zxingCommit}'`,
      `  pod 'ZXingObjC/PDF417', :git => '${zxing}', :commit => '${zxingCommit}'`,
      `  pod 'ReachabilitySwift', :git => '${reachability}', :commit => '${reachabilityCommit}'`,
      "  # <<< plugins/pinned-pods.js: pins",
    ].join("\n"),
  );
  // Only the parts of ZXing the barcode scanner uses, not its default subspec with all of it.
  expect(target).not.toMatch(/pod 'ZXingObjC',/);
  // The checks come after use_react_native!, which decides how React Native's dependencies
  // come, and before the app's post_install hook.
  const checks = target.indexOf("# >>> plugins/pinned-pods.js: checks");
  expect(checks).toBeGreaterThan(target.indexOf("use_react_native!("));
  expect(target.indexOf("post_install do |installer|")).toBeGreaterThan(checks);
  expect(target).toContain(
    "  if ReactNativeDependenciesUtils.build_react_native_deps_from_source()\n    raise",
  );
  expect(target).toContain("  pre_install do |installer|\n");
  expect(target).toContain("!hermes.root_spec.source.key?(:http)");
  // Everything else stays as the template has it. The pins follow a line and the checks precede one.
  expect(
    podfile
      .replace(/\n[ \t]*# >>> [^\n]*: pins\n[\s\S]*?# <<< [^\n]*: pins(?=\n)/, "")
      .replace(block("checks"), ""),
  ).toBe(template);
});

test("the plugin replaces what an earlier prebuild added, so a changed pin takes effect", () => {
  const first = plugin.pinPods(templatePodfile());
  expect(plugin.pinPods(first)).toBe(first);
  const pins = {
    ...plugin.PINNED_PODS,
    ReachabilitySwift: {
      version: "5.2.3",
      git: reachability,
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
  };
  const again = plugin.pinPods(first, pins);
  expect(again).toBe(plugin.pinPods(templatePodfile(), pins));
  expect(again).not.toContain(reachabilityCommit);
});

test("the plugin stops the build when the Podfile has no place for the pins or the checks", () => {
  expect(() =>
    plugin.pinPods("target 'App' do\n  post_install do |installer|\n  end\nend\n"),
  ).toThrow(/no .*use_expo_modules!.* line to put pins at/);
  expect(() => plugin.pinPods("target 'App' do\n  use_expo_modules!\nend\n")).toThrow(
    /no .*post_install.* line to put checks at/,
  );
});

test("the plugin refuses a pin that isn't a full commit, or that would break out of the Podfile", () => {
  const podfile =
    "target 'App' do\n  use_expo_modules!\n  post_install do |installer|\n  end\nend\n";
  const pin = plugin.PINNED_PODS.ZXingObjC as Pin;
  expect(() => plugin.pinPods(podfile, { ZXingObjC: { ...pin, commit: "3.6.9" } })).toThrow(
    /full commit SHA/,
  );
  expect(() =>
    plugin.pinPods(podfile, { ZXingObjC: { ...pin, git: "https://x.test/a.git'; `id`" } }),
  ).toThrow(/full commit SHA/);
  expect(() => plugin.pinPods(podfile, { "X', :path => '/tmp": pin })).toThrow(/full commit SHA/);
  expect(() =>
    plugin.pinPods(podfile, { ZXingObjC: { ...pin, subspecs: ["OneD', :path => '/tmp"] } }),
  ).toThrow(/full commit SHA/);
  expect(() => plugin.pinPods(podfile, { ZXingObjC: { ...pin, subspecs: [] } })).toThrow(
    /full commit SHA/,
  );
});

test("the plugin runs for every app variant", () => {
  for (const variant of ["", "preflight"]) {
    vi.stubEnv("EDO_APP_VARIANT", variant);
    expect(resolve({ config: base }).plugins).toContain("./plugins/pinned-pods.js");
  }
});

const zxingSource = `  ZXingObjC:
    :commit: ${zxingCommit}
    :git: ${zxing}
`;
const reachabilitySource = `  ReachabilitySwift:
    :commit: ${reachabilityCommit}
    :git: ${reachability}
`;
const pinnedDependencies = `  - ReachabilitySwift (from \`${reachability}\`, commit \`${reachabilityCommit}\`)
  - ZXingObjC/OneD (from \`${zxing}\`, commit \`${zxingCommit}\`)
  - ZXingObjC/PDF417 (from \`${zxing}\`, commit \`${zxingCommit}\`)
`;

// Shaped like the Podfile.lock `pod install` writes for Edo, cut down to a few pods.
const lockfile = ({
  dependencies = pinnedDependencies,
  specRepos = "",
  sources = reachabilitySource + zxingSource,
  checkout = reachabilitySource + zxingSource,
} = {}) => `PODS:
  - EXUpdates (58.0.23):
    - EASClient
    - ExpoModulesCore
    - ReachabilitySwift
  - ExpoCamera (58.0.14):
    - ExpoModulesCore
  - ExpoCameraBarcodeScanning (58.0.14):
    - ExpoCamera
    - ZXingObjC/OneD
    - ZXingObjC/PDF417
  - hermes-engine (260318099.0.5):
    - hermes-engine/Pre-built (= 260318099.0.5)
  - hermes-engine/Pre-built (260318099.0.5)
  - ReachabilitySwift (5.2.4)
  - "React-Core/Default (0.88.1)":
    - React-cxxreact
  - ZXingObjC/Core (3.6.9)
  - ZXingObjC/OneD (3.6.9):
    - ZXingObjC/Core
  - ZXingObjC/PDF417 (3.6.9):
    - ZXingObjC/Core

DEPENDENCIES:
  - "EXUpdates (from \`../../../node_modules/.pnpm/expo-updates@58.0.23/node_modules/expo-updates/ios\`)"
  - "ExpoCamera (from \`../../../node_modules/.pnpm/expo-camera@58.0.14/node_modules/expo-camera/ios\`)"
  - "ExpoCameraBarcodeScanning (from \`../../../node_modules/.pnpm/expo-camera@58.0.14/node_modules/expo-camera/ios\`)"
  - hermes-engine (from \`../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec\`)
  - React-Core (from \`../../../node_modules/react-native/\`)
${dependencies}${specRepos}
EXTERNAL SOURCES:
  EXUpdates:
    :path: "../../../node_modules/.pnpm/expo-updates@58.0.23/node_modules/expo-updates/ios"
  ExpoCamera:
    :path: "../../../node_modules/.pnpm/expo-camera@58.0.14/node_modules/expo-camera/ios"
  ExpoCameraBarcodeScanning:
    :path: "../../../node_modules/.pnpm/expo-camera@58.0.14/node_modules/expo-camera/ios"
  hermes-engine:
    :podspec: "../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec"
    :tag: hermes-v250829098.0.5
  React-Core:
    :path: "../../../node_modules/react-native/"
${sources}
CHECKOUT OPTIONS:
${checkout}
SPEC CHECKSUMS:
  ReachabilitySwift: 32793e867593cfc1177f5d16491e3a197d2fccda
  ZXingObjC: 8898711ab495761b2dbbdec76d90164a6d7e14c5

PODFILE CHECKSUM: 4f1f6a2b9c7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f

COCOAPODS: 1.16.2
`;

test("the lockfile check passes when every pod comes from node_modules or a pinned commit", () => {
  expect(podPinProblems(lockfile())).toEqual([]);
});

test("the lockfile check finds the pods trunk picks the release of, as before the pins", () => {
  // Without the plugin only the native modules name them, with no version.
  const before = lockfile({
    dependencies: "",
    specRepos: "\nSPEC REPOS:\n  trunk:\n    - ReachabilitySwift\n    - ZXingObjC\n",
    sources: "",
    checkout: "",
  });
  expect(podPinProblems(before)).toEqual([
    "ReachabilitySwift 5.2.4 comes from the spec repo trunk. Pin its release by commit in plugins/pinned-pods.js.",
    "ZXingObjC 3.6.9 comes from the spec repo trunk. Pin its release by commit in plugins/pinned-pods.js.",
    "plugins/pinned-pods.js pins ZXingObjC, but it comes from somewhere else.",
    "plugins/pinned-pods.js pins ReachabilitySwift, but it comes from somewhere else.",
  ]);
});

test("the lockfile check finds a new pod from trunk, even one asked for at an exact version", () => {
  const text = lockfile({
    dependencies: `${pinnedDependencies}  - SocketRocket (= 0.7.1)\n`,
    specRepos: "\nSPEC REPOS:\n  trunk:\n    - SocketRocket\n",
  }).replace(
    "  - ReachabilitySwift (5.2.4)\n",
    "  - ReachabilitySwift (5.2.4)\n  - SocketRocket (0.7.1)\n",
  );
  expect(podPinProblems(text)).toEqual([
    expect.stringMatching(/^SocketRocket 0\.7\.1 comes from the spec repo trunk/),
  ]);
});

test("the lockfile check finds pods from a git tag or branch, and pods downloaded from a URL", () => {
  const sources = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Tracking:
    :branch: main
    :git: https://github.com/example/tracking.git
  Remote:
    :podspec: https://example.com/Remote.podspec
  Zipped:
    :http: https://example.com/zipped.zip
`;
  // CocoaPods records the commit a branch had, which must not count as a pin.
  const checkout = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Tracking:
    :commit: 0123456789abcdef0123456789abcdef01234567
    :git: https://github.com/example/tracking.git
`;
  const text = lockfile({
    sources: reachabilitySource + zxingSource + sources,
    checkout: reachabilitySource + zxingSource + checkout,
  });
  expect(podPinProblems(text)).toEqual([
    "Moved comes from git without a commit.",
    "Tracking comes from git without a commit.",
    "Remote is downloaded from a URL, which pins nothing.",
    "Zipped is downloaded from a URL, which pins nothing.",
  ]);
});

test("the lockfile check finds a pin at another commit, or whose commit is another release", () => {
  const pins = {
    ...plugin.PINNED_PODS,
    ZXingObjC: { ...(plugin.PINNED_PODS.ZXingObjC as Pin), commit: "f".repeat(40) },
  };
  expect(podPinProblems(lockfile(), pins)).toEqual([
    "plugins/pinned-pods.js pins ZXingObjC, but it comes from somewhere else.",
  ]);
  const text = lockfile().replaceAll(/ZXingObjC\/(\w+) \(3\.6\.9\)/g, "ZXingObjC/$1 (3.7.0)");
  expect(podPinProblems(text)).toEqual([
    "plugins/pinned-pods.js says ZXingObjC 3.6.9, but its commit is 3.7.0.",
  ]);
});

test("the lockfile check finds a pin nothing needs any more, since the pin alone installs the pod", () => {
  // As when the barcode scanner is turned off.
  const text = lockfile().replace(
    "    - ExpoCamera\n    - ZXingObjC/OneD\n    - ZXingObjC/PDF417\n",
    "    - ExpoCamera\n",
  );
  expect(podPinProblems(text)).toEqual([
    "plugins/pinned-pods.js pins ZXingObjC, but no pod depends on it any more.",
  ]);
});

test("the lockfile check finds a pod the lockfile gives no source for", () => {
  const text = lockfile().replace(
    "  - ReachabilitySwift (5.2.4)\n",
    "  - ReachabilitySwift (5.2.4)\n  - Stray (1.0)\n",
  );
  expect(podPinProblems(text)).toEqual(["Stray has no source in the Podfile.lock."]);
});

test("the lockfile check fails on a file that isn't a Podfile.lock rather than passing it", () => {
  expect(podPinProblems("")).toEqual(["The Podfile.lock lists no pods."]);
});
