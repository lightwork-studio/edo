#!/usr/bin/env bash
# Sends Sentry what turns Preflight's crash reports back into source lines, for the workflow's sentry
# job, whose environment holds Sentry's token and nothing else.
#
#   upload-sentry.sh build <folder> [<build root>]   the app's bundle, its source map and dSYMs
#   upload-sentry.sh ota <folder>                    an update's export
#
# The build root is where the native build checked out the repository, which Sentry strips from the
# map's source paths. The files come from jobs that ran untrusted code, so check-sentry-files.cjs
# checks them before anything reads them, and the runner takes no commands from what is printed.
# A release that is already out never fails over this: the run's summary says what is missing.
set -uo pipefail

cd "$(dirname "$0")/.."

kind="${1:-}"
folder="${2:-}"
root="${3:-}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stderr}"
note() { echo "$1" >>"$summary"; }

if [[ -z "${SENTRY_AUTH_TOKEN:-}" ]]; then
  echo "::warning::SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry."
  note "SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry."
  exit 0
fi
if [[ ! -d "$folder" ]]; then
  note "This release left no files for Sentry: its crash reports show bundled code."
  exit 0
fi

# Anything below may quote the files' contents, and the runner obeys commands such as ::set-output
# in what a step prints. It takes none until it reads this token again when the script ends.
resume="$(node -p 'crypto.randomUUID()')"
trap 'printf "\n::%s::\n" "$resume"' EXIT
echo "::stop-commands::$resume"

# The check names the part it refused in fixed words, never a file's name.
if ! refused="$(node scripts/check-sentry-files.cjs "$kind" "$folder" 2>&1)"; then
  note "Nothing went to Sentry: the check refused $refused"
  exit 0
fi

# The organization, project and region of Sentry's plugin in app.json.
export SENTRY_ORG=lightwork-studio SENTRY_PROJECT=edo SENTRY_URL=https://de.sentry.io/
cli="$(node -p 'require.resolve("@sentry/cli/bin/sentry-cli",
  {paths: [require.resolve("@sentry/react-native/package.json")]})')"
sentry() {
  if ! timeout 300 node "$cli" "$@"; then
    note "An upload to Sentry failed: some crash reports from this release show bundled code."
  fi
}

case "$kind" in
  build)
    if [[ -f "$folder/main.jsbundle.map" ]]; then
      # The bundle is Hermes bytecode, so Sentry takes its debug ID from the map.
      strip=()
      if [[ "$root" =~ ^/[A-Za-z0-9/_.-]+$ ]]; then strip=(--strip-prefix "$root"); fi
      sentry sourcemaps upload --debug-id-reference "${strip[@]}" \
        "$folder/main.jsbundle" "$folder/main.jsbundle.map"
    else
      note "The build left no source map for Sentry: crash reports show bundled code."
    fi
    if [[ -d "$folder/dSYMs" ]]; then
      sentry debug-files upload "$folder/dSYMs"
    else
      note "The build left no dSYMs for Sentry: native crash reports show addresses."
    fi
    ;;
  ota)
    # The check leaves exactly one bundle, with its map beside it. The map's paths are already
    # relative to the project.
    bundles=("$folder"/_expo/static/js/ios/*.hbc)
    # Expo's export names the map's debug ID only debugId: write both, like Sentry's copy-debugid.js.
    node -e '
      const fs = require("node:fs");
      const map = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (typeof map.debugId === "string" && !map.debug_id) {
        fs.writeFileSync(process.argv[1], JSON.stringify({ ...map, debug_id: map.debugId }));
      }' "${bundles[0]}.map" || note "The update's map couldn't be read for its debug ID."
    sentry sourcemaps upload --debug-id-reference "${bundles[0]}" "${bundles[0]}.map"
    ;;
esac
exit 0
