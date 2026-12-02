#!/usr/bin/env bash
set -euo pipefail

ipa="${1:?The signed iOS archive is required.}"
revision="${2:?The approved revision is required.}"
runtime="${3:?The approved runtime is required.}"
run_id="${4:?The authorized workflow run is required.}"
[[ -f "$ipa" && ! -L "$ipa" && "$revision" =~ ^[0-9a-f]{40}$ &&
   "$runtime" =~ ^[0-9a-f]{40}$ && "$run_id" =~ ^[1-9][0-9]*$ ]]

umask 077
work="$(mktemp -d "${RUNNER_TEMP:?}/edo-preflight-ipa.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
unset UNZIP UNZIPOPT ZIPINFO ZIPINFOOPT
unzip -Z -1 "$ipa" > "$work/files"
info="$(grep -E '^Payload/[^/]+\.app/Info\.plist$' "$work/files")"
[[ "$info" =~ ^Payload/[A-Za-z0-9\ _.-]+\.app/Info\.plist$ ]]
expo="${info%/Info.plist}/Expo.plist"
test "$(grep -Fxc "$expo" "$work/files")" -eq 1
unzip -p "$ipa" "$info" > "$work/Info.plist"
unzip -p "$ipa" "$expo" > "$work/Expo.plist"

plist() { plutil -extract "$1" raw -expect string -n -o - "$work/$2.plist"; }
plist_equals() { plist "$1" "$2" | cmp -s - <(printf '%s' "$3"); }
plist_equals CFBundleIdentifier Info studio.lightwork.edo
plist_equals DTPlatformName Info iphoneos
plist_equals EXUpdatesURL Expo https://u.expo.dev/fd9dba15-d0b8-4594-a2b0-aed4cc0a0b7a
plist_equals EXUpdatesRequestHeaders.expo-channel-name Expo preflight
if plist_equals EXUpdatesRuntimeVersion Expo file:fingerprint; then
  fingerprint="${info%/Info.plist}/EXUpdates.bundle/fingerprint"
  test "$(grep -Fxc "$fingerprint" "$work/files")" -eq 1
  unzip -p "$ipa" "$fingerprint" | cmp -s - <(printf '%s' "$runtime")
else
  plist_equals EXUpdatesRuntimeVersion Expo "$runtime"
fi
version="$(plist CFBundleShortVersionString Info)"
build="$(plist CFBundleVersion Info)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$build" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]
plist_equals CFBundleShortVersionString Info "$version"
plist_equals CFBundleVersion Info "$build"
digest="$(shasum -a 256 "$ipa" | cut -d ' ' -f 1)"
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
jq -nc --arg revision "$revision" --arg runtime "$runtime" --arg runId "$run_id" \
  --arg marketingVersion "$version" --arg buildNumber "$build" --arg archiveSha256 "$digest" \
  '{$revision,$runtime,$runId,$marketingVersion,$buildNumber,$archiveSha256}'
