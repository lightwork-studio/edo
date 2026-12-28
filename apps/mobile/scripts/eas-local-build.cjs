#!/usr/bin/env node
// What `eas build --local` runs to build the app (EAS_LOCAL_BUILD_PLUGIN_PATH in
// scripts/publish-preflight.sh), in place of an eas-cli-local-build-plugin it would download. Here it builds nothing: another job, without credentials, already did
// (scripts/build-app.sh). eas-cli hands over the next build number and the signing credentials it
// gets from EAS, and this signs that app.
//
// Takes EDO_UNSIGNED_APP, the archive build-app.sh wrote, and EDO_EXPECTED_RUNTIME, the runtime version
// the app must have been built with. Once the app is signed, writes its version and build number to
// EDO_SIGNED_BUILD_FILE, so nobody has to read them back out of the app.
"use strict";
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { signApp } = require("./sign-app.cjs");

function refuse(reason) {
  // The reason may quote the app, so it stays on one line and can't fake another line of the log.
  console.error(`Refusing to sign: ${reason.replace(/[^\x20-\x7e]/g, "?")}`);
  process.exit(1);
}

const input = process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
if (!input) refuse("eas-cli handed over no job.");
// Nothing started below needs the credentials in it, or the Expo token.
delete process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
delete process.env.EXPO_TOKEN;
const { job } = JSON.parse(Buffer.from(input, "base64").toString("utf8"));
if (job?.platform !== "ios") refuse(`the job is for ${job?.platform}, not ios.`);

const { EDO_UNSIGNED_APP, EDO_EXPECTED_RUNTIME, EDO_SIGNED_BUILD_FILE } = process.env;
const { EAS_LOCAL_BUILD_ARTIFACT_PATH } = process.env;
if (!EDO_UNSIGNED_APP) refuse("EDO_UNSIGNED_APP names no app to sign.");
if (!EDO_SIGNED_BUILD_FILE) refuse("EDO_SIGNED_BUILD_FILE names no file.");
if (!EAS_LOCAL_BUILD_ARTIFACT_PATH) refuse("eas build needs --output.");

// The app config after its plugins ran, as the build job's native project got it.
const config = JSON.parse(
  execFileSync(
    process.execPath,
    [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
    {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, EXPO_NO_DOTENV: "1" },
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 * 1024 * 1024,
    },
  ),
);

// EAS keeps credentials by Xcode target, and Edo has only one.
const targets = Object.entries(job.secrets?.buildCredentials ?? {});
if (targets.length !== 1) {
  refuse(
    `EAS has credentials for ${targets.map(([name]) => name).join(", ") || "no app"}, not for one app.`,
  );
}
const buildNumber = job.version?.buildNumber;

try {
  signApp({
    archive: EDO_UNSIGNED_APP,
    ipa: EAS_LOCAL_BUILD_ARTIFACT_PATH,
    credentials: targets[0][1],
    entitlements: config.ios?.entitlements ?? {},
    buildNumber,
    expected: {
      bundleId: config.ios?.bundleIdentifier,
      version: config.version,
      channel: job.updates?.channel,
      runtime: EDO_EXPECTED_RUNTIME,
    },
  });
  writeFileSync(
    EDO_SIGNED_BUILD_FILE,
    JSON.stringify({ version: config.version, build: buildNumber }),
  );
} catch (error) {
  refuse(error.message);
}
