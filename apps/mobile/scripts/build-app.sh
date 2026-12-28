#!/usr/bin/env bash
# Builds Edo Preflight for iPhones without signing it, for the build job of the Preflight workflow.
#
#   build-app.sh <output.tar> [<sentry folder>]
#
# The settings built into the app are those of the preflight build profile in eas.json.
#
# The native build runs code from outside the lockfile (CocoaPods' pods and what they download), so
# it gets no credentials and refuses to run beside any. The workflow's publish job, which has them,
# signs the result with scripts/sign-app.cjs and never builds anything itself.
#
# The archive holds the app and its crash symbols: <Name>.app and Symbols/. The Sentry folder, if
# given, gets the JavaScript bundle's source map and the app's dSYMs, which the publish job uploads
# to Sentry: nothing here holds Sentry's token, so the build uploads nothing itself.
set -euo pipefail

cd "$(dirname "$0")/.."

output="${1:?Expected a file to write the unsigned app to}"
sentry_out="${2:-}"
for name in EXPO_TOKEN ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN GITHUB_TOKEN \
  SENTRY_AUTH_TOKEN; do
  if [ -n "${!name:-}" ]; then
    echo "$name is set: the native build must not run beside a credential." >&2
    exit 1
  fi
done
# The settings and the update channel the publish job expects come from the same build profile.
settings="$(node -e '
  const build = require("./eas.json").build.preflight;
  console.log("channel=" + build.channel);
  for (const [key, value] of Object.entries(build.env)) console.log(key + "=" + value);
')"
while IFS= read -r line; do export "${line?}"; done <<<"$settings"
node scripts/check-preflight-env.cjs

# The runtime version goes into the app. Resolved before ios/ exists, like the publish job does.
runtime="$(pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).runtimeVersion??""))')"
if [ -z "$runtime" ]; then
  echo "Could not resolve the iOS runtime version." >&2
  exit 1
fi
echo "Building Edo Preflight, runtime version $runtime, channel $channel"

rm -rf ios
EXPO_IMAGE_UTILS_NO_SHARP=1 pnpm exec expo prebuild --platform ios --no-install
# The channel isn't part of the app config, since it would change the runtime version.
plutil -replace EXUpdatesRequestHeaders -json "{\"expo-channel-name\":\"$channel\"}" \
  ios/*/Supporting/Expo.plist

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(cd ios && LANG=en_US.UTF-8 pod install)
bash scripts/check-pods.sh ios
workspace="$(echo ios/*.xcworkspace)"
# Sentry's build phases bundle the JavaScript and skip their uploads. The bundle phase writes the
# Hermes source map where SOURCEMAP_FILE says, and the packager's map, which holds the debug ID,
# into the build products.
mkdir "$work/maps"
SENTRY_DISABLE_AUTO_UPLOAD=true SOURCEMAP_FILE="$work/maps/main.jsbundle.map" \
  EXPO_UPDATES_FINGERPRINT_OVERRIDE="$runtime" EXPO_UPDATES_WORKFLOW_OVERRIDE=managed \
  xcodebuild -workspace "$workspace" -scheme "$(basename "$workspace" .xcworkspace)" \
  -configuration Release -destination 'generic/platform=iOS' -archivePath "$work/app.xcarchive" \
  -derivedDataPath "$work/derived" -quiet CODE_SIGNING_ALLOWED=NO archive

mkdir "$work/out" "$work/out/Symbols"
cp -R "$work/app.xcarchive/Products/Applications/"*.app "$work/out/"
# App Store Connect names the functions in crash reports with these. Xcode's export adds the same.
for dwarf in "$work/app.xcarchive/dSYMs/"*.dSYM/Contents/Resources/DWARF/*; do
  xcrun symbols -noTextInSOD -noDaemon -arch all -symbolsPackageDir "$work/out/Symbols" "$dwarf" \
    >/dev/null
done
# A tar keeps the files' modes, which workflow artifacts don't.
COPYFILE_DISABLE=1 tar -cf "$output" -C "$work/out" .
echo "Wrote the unsigned app to $output"

if [ -n "$sentry_out" ]; then
  mkdir -p "$sentry_out/dSYMs"
  packager_map="$(find "$work/derived" -path '*Release-iphoneos/main.jsbundle.map' -print -quit)"
  test -s "$work/maps/main.jsbundle.map" && test -s "$packager_map"
  # Hermes's composed map loses the debug ID that ties it to crash reports; Sentry's script copies it.
  node "$(node -p 'require.resolve("@sentry/react-native/scripts/copy-debugid.js")')" \
    "$packager_map" "$work/maps/main.jsbundle.map"
  cp "$work/maps/main.jsbundle.map" "$sentry_out/"
  cp -R "$work/app.xcarchive/dSYMs/." "$sentry_out/dSYMs/"
  echo "Wrote the source map and dSYMs for Sentry to $sentry_out"
fi
