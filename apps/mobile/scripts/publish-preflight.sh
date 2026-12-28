#!/usr/bin/env bash
# Ships Edo Preflight to the internal TestFlight testers, for .github/workflows/preflight-publish.yml.
#
#   publish-preflight.sh decide    Exports an update for the newest build, or says that a new build is
#                                  needed (`action` and `runtime` in GITHUB_OUTPUT).
#   publish-preflight.sh ota       Checks everything again and publishes that update.
#   publish-preflight.sh publish   Signs the app that the build job made without credentials
#                                  (scripts/build-app.sh), uploads it to App Store Connect and reports
#                                  it (`built`, `version` and `build_number`). Needs macOS.
#   publish-preflight.sh deliver   Waits until the testers have that build.
#
# The workflow's record job records each uploaded build as a GitHub deployment to edo-preflight of the
# task ios-build, which is where later runs find the newest one.
set -euo pipefail
cd "$(dirname "$0")/.."

stage="${1:-}"
if [[ "${GITHUB_ACTIONS:-}" != true || "${GITHUB_REPOSITORY:-}" != lightwork-studio/edo ||
      ! "${TARGET:-}" =~ ^[0-9a-f]{40}$ || "$(git rev-parse HEAD)" != "$TARGET" ||
      -n "$(git status --porcelain)" ]]; then
  echo "Preflight requires a clean checkout of the verified Edo main revision." >&2
  exit 1
fi
: "${RUNNER_TEMP:?GitHub runner temporary storage is required.}"
umask 077
work="$(mktemp -d "$RUNNER_TEMP/edo-preflight.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT

# Reads {runtime, version, build} or null from $work/newest.json.
plan() {
  jq -n --arg runtime "$1" --arg force "${FORCE_BUILD:-false}" \
    --slurpfile newest "$work/newest.json" --slurpfile testflight "$work/testflight.json" \
    '{runtime:$runtime,forceBuild:($force=="true"),newest:$newest[0],testFlight:$testflight[0]}' \
    | node scripts/preflight-plan.mts > "$work/plan.json"
  action="$(jq -er '.action' "$work/plan.json")"
}

if [[ "$stage" == deliver ]]; then
  runtime="${PREFLIGHT_RUNTIME:?The uploaded build is required.}"
  jq -n --arg runtime "$runtime" --arg version "${PREFLIGHT_VERSION:?}" --arg build "${PREFLIGHT_BUILD:?}" \
    '{runtime:$runtime,version:$version,build:$build}' > "$work/newest.json"
  deadline=$((SECONDS + 1500))
  while true; do
    # Apple's API may fail once in all that time.
    action=wait
    if node scripts/preflight-apple.mts > "$work/testflight.json"; then FORCE_BUILD=false plan "$runtime"; fi
    if [[ "$action" == ota ]]; then
      printf 'Edo iOS build %s is available in internal TestFlight.\n' "$PREFLIGHT_BUILD" >> "$GITHUB_STEP_SUMMARY"
      exit 0
    fi
    if [[ "$action" != wait ]] || (( SECONDS >= deadline )); then
      echo "Build $PREFLIGHT_BUILD has not appeared in Edo's internal TestFlight group." >&2
      exit 1
    fi
    sleep 30
  done
fi

: "${EXPO_TOKEN:?Configure EXPO_TOKEN in the Edo Preflight environment.}"
# Kept out of the environment, so no command below gets them by accident.
asc_key="${ASC_API_KEY_P8:-}"
asc_key_id="${ASC_API_KEY_ID:-}"
asc_issuer_id="${ASC_API_ISSUER_ID:-}"
gh_token="${GH_TOKEN:-}"
sentry_token="${SENTRY_AUTH_TOKEN:-}"
unset ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN SENTRY_AUTH_TOKEN

# The lockfile pins eas-cli and everything it loads, since it runs with the release credentials.
eas() { pnpm exec eas "$@"; }

# Sends Sentry what turns crash reports back into source lines. Only the given command gets the
# token, with the organization, project and region of Sentry's plugin in app.json, so nothing
# evaluates the app's config to find them. A release that is already out never fails over it: the
# summary says what is missing.
sentry_upload() {
  if [[ -z "$sentry_token" ]]; then
    echo "SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry." >> "$GITHUB_STEP_SUMMARY"
    return 0
  fi
  if ! (
    unset EXPO_TOKEN
    export SENTRY_AUTH_TOKEN="$sentry_token"
    export SENTRY_ORG=lightwork-studio SENTRY_PROJECT=edo SENTRY_URL=https://de.sentry.io/
    "$@"
  ); then
    echo "The upload to Sentry failed: crash reports from this release show bundled code." \
      >> "$GITHUB_STEP_SUMMARY"
  fi
}

# The CLI that @sentry/react-native brings.
sentry_cli() {
  local cli
  cli="$(node -p 'require.resolve("@sentry/cli/bin/sentry-cli",
    {paths: [require.resolve("@sentry/react-native/package.json")]})')"
  "$cli" "$@"
}

require_current_main() {
  local remote
  remote="$(git ls-remote --exit-code origin refs/heads/main)"
  if [[ "${remote%%$'\t'*}" != "$TARGET" ]]; then
    echo "A newer main revision is available. Skipping this release."
    exit 0
  fi
}

# Main may move while the app is built, and that build still ships: later runs wait for this one.
if [[ "$stage" != publish || "${PREFLIGHT_DECIDED:-}" != true ]]; then require_current_main; fi
build_env="$(node -e '
  const { env } = require("./eas.json").build.preflight;
  for (const [name, value] of Object.entries(env)) console.log(name + "=" + value);
')"
while IFS= read -r entry; do export "${entry?}"; done <<< "$build_env"
node scripts/check-preflight-env.cjs
message="Edo Preflight ${TARGET:0:12} (${GITHUB_RUN_ID:?})"

resolve_runtime() {
  env -u EXPO_TOKEN pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed \
    | jq -er '.runtimeVersion | select(test("^[0-9a-f]{40}$"))'
}

check_preview_profile() {
  eas env:pull preview --path "$work/preview.env" --non-interactive > "$work/preview.log"
  node scripts/check-preflight-env.cjs "$work/preview.env"
  test -z "$(git status --porcelain)"
}

require_preflight_channel() {
  local allow_missing="$1" offset=0 count
  : > "$work/channel-pages"
  while true; do
    eas channel:list --limit 25 --offset "$offset" --json --non-interactive > "$work/page.json"
    jq -ec '.currentPage | if type != "array" then error("Invalid Expo channels") else
      map({name,isPaused,branchMapping,updateBranches:[.updateBranches[]|{id,name}]}) end' \
      "$work/page.json" >> "$work/channel-pages"
    count="$(jq -er '.currentPage | length' "$work/page.json")"
    if (( count < 25 )); then break; fi
    offset=$((offset + count))
  done
  jq -sec --arg allow_missing "$allow_missing" '
    add as $channels
    | [$channels[] | select(.name == "preflight")] as $selected
    | if ($selected | length) == 0 and $allow_missing == "true"
      then all($channels[]; all(.updateBranches[]; .name != "preflight"))
      elif ($selected | length) != 1 then false
      else $selected[0] as $channel
        | ($channel.branchMapping | fromjson) as $mapping
        | $mapping.data[0].branchId as $branch
        | $channel.isPaused == false and $mapping.version == 0 and ($mapping.data | length) == 1
          and $mapping.data[0].branchMappingLogic == "true" and ($branch | type) == "string"
          and $channel.updateBranches == [{id:$branch,name:"preflight"}]
          and all($channels[] | select(.name != "preflight");
            (.branchMapping | fromjson | .data | all(.branchId != $branch)))
      end
    | if . == true then true else error("Edo Preflight needs its own active Expo branch") end
  ' "$work/channel-pages" > /dev/null
}

plan_release() {
  printf '%s' "${TESTFLIGHT_EVIDENCE:?Fresh TestFlight evidence is required.}" > "$work/testflight.json"
  check_preview_profile
  runtime="$(resolve_runtime)"
  GH_TOKEN="${gh_token:?GitHub access is required to read the build records.}" gh api \
    "repos/$GITHUB_REPOSITORY/deployments?environment=edo-preflight&task=ios-build&per_page=1" \
    | jq -c '.[0].payload // null' > "$work/newest.json"
  plan "$runtime"
}

case "$stage" in
  decide)
    plan_release
    case "$action" in
      ota)
        : "${PREFLIGHT_OTA_DIR:?The iOS export destination is required.}"
        env -u EXPO_TOKEN pnpm exec expo export --platform ios --dump-sourcemap --output-dir "$PREFLIGHT_OTA_DIR"
        ;;
      build)
        require_preflight_channel true
        echo "Testers need a new build, which is made on macOS next." >> "$GITHUB_STEP_SUMMARY"
        ;;
      *)
        echo "Testers don't have build $(jq -r '.build' "$work/plan.json") yet, so its update can't ship." \
          "Re-run all jobs once TestFlight has it, or dispatch force_build if it never arrives." >&2
        exit 1
        ;;
    esac
    printf 'action=%s\nruntime=%s\n' "$action" "$runtime" >> "$GITHUB_OUTPUT"
    ;;
  ota)
    : "${PREFLIGHT_OTA_DIR:?The exported iOS bundle is required.}"
    test -s "$PREFLIGHT_OTA_DIR/metadata.json"
    plan_release
    test "$runtime" = "$PREFLIGHT_RUNTIME"
    test "$action" = ota
    require_preflight_channel false
    require_current_main
    eas update --branch preflight --platform ios --environment preview \
      --skip-bundler --input-dir "$PREFLIGHT_OTA_DIR" --message "$message" --non-interactive
    printf '%s\n' "$message published an iOS OTA update for $runtime." >> "$GITHUB_STEP_SUMMARY"
    sentry_upload pnpm exec sentry-expo-upload-sourcemaps "$PREFLIGHT_OTA_DIR"
    ;;
  publish)
    : "${asc_key:?A build needs ASC_API_KEY_P8.}"
    : "${asc_key_id:?A build needs ASC_API_KEY_ID.}"
    : "${asc_issuer_id:?A build needs ASC_API_ISSUER_ID.}"
    : "${EDO_UNSIGNED_APP:?A build needs EDO_UNSIGNED_APP, the app to sign.}"
    check_preview_profile
    test "$(resolve_runtime)" = "${PREFLIGHT_RUNTIME:?The runtime the build was made for is required.}"
    # `eas build --local` gets the next build number and the signing credentials from EAS. In place
    # of a build it starts this script, which signs the app and refuses one with another runtime.
    # Frozen: eas-cli fails on a bad provisioning profile instead of replacing it on EAS.
    export EAS_LOCAL_BUILD_PLUGIN_PATH="$PWD/scripts/eas-local-build.cjs"
    export EDO_EXPECTED_RUNTIME="$PREFLIGHT_RUNTIME" EDO_SIGNED_BUILD_FILE="$work/signed.json"
    # The app is untrusted, and the runner obeys commands such as ::set-output in anything a step
    # prints. The signer and the upload can both quote the app, so the runner takes none from here on,
    # until it reads this token again when the script ends. One stream keeps them in order.
    resume="$(node -p 'crypto.randomUUID()')"
    trap 'rm -rf -- "$work"; printf "\n::%s::\n" "$resume"' EXIT
    echo "::stop-commands::$resume"
    # The app's files go into the archive with the modes they are unpacked with, readable by all.
    umask 022
    eas build --platform ios --profile preflight --local --non-interactive --freeze-credentials \
      --output "$work/Edo.ipa" 2>&1
    signed="$(jq -er '"version=\(.version)\nbuild_number=\(.build)"' "$EDO_SIGNED_BUILD_FILE")"
    # eas.json names these variables. The key is written to a file only for the upload.
    export ASC_API_KEY_PATH="$work/app-store-connect.p8"
    ASC_API_KEY_P8="$asc_key" node -e 'require("node:fs").writeFileSync(process.env.ASC_API_KEY_PATH,
      process.env.ASC_API_KEY_P8.replaceAll("\\n", "\n").trim() + "\n", {mode:0o600})'
    ASC_API_KEY_ID="$asc_key_id" ASC_API_ISSUER_ID="$asc_issuer_id" \
      eas submit --platform ios --profile preflight --path "$work/Edo.ipa" --wait \
      --no-auto-testflight-setup --non-interactive 2>&1
    # Reported only once App Store Connect has it, so a refused build is never recorded.
    printf 'built=%s\n%s\n' "$PREFLIGHT_RUNTIME" "$signed" >> "$GITHUB_OUTPUT"
    # Nothing after the upload needs App Store Connect's key.
    rm -f -- "$ASC_API_KEY_PATH"
    unset ASC_API_KEY_PATH
    # The build job wrote these without credentials; they come from the same untrusted build. The
    # bundle is Hermes bytecode, so Sentry takes its debug ID from the map.
    sentry_files="${EDO_SENTRY_FILES:-}"
    if [[ -n "$sentry_files" && -s "$sentry_files/main.jsbundle" &&
      -s "$sentry_files/main.jsbundle.map" ]]; then
      sentry_upload sentry_cli sourcemaps upload --debug-id-reference \
        "$sentry_files/main.jsbundle" "$sentry_files/main.jsbundle.map"
    else
      echo "The build left no source map for Sentry." >> "$GITHUB_STEP_SUMMARY"
    fi
    ;;
  *)
    echo "Expected a supported Preflight stage." >&2
    exit 1
    ;;
esac
