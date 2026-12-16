#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "${GITHUB_ACTIONS:-}" != true || "${GITHUB_REPOSITORY:-}" != lightwork-studio/edo ||
      ! "${TARGET:-}" =~ ^[0-9a-f]{40}$ || "$(git rev-parse HEAD)" != "$TARGET" ||
      -n "$(git status --porcelain)" ]]; then
  echo "Preflight requires a clean checkout of the verified Edo main revision." >&2
  exit 1
fi
if [[ "$1" != recover-local ]]; then
  : "${EXPO_TOKEN:?Configure EXPO_TOKEN in the Edo Preflight environment.}"
fi
: "${RUNNER_TEMP:?GitHub runner temporary storage is required.}"
local_ipa="$RUNNER_TEMP/edo-preflight.ipa"
local_archive_file="$RUNNER_TEMP/local-archive.json"
local_submission_file="$RUNNER_TEMP/local-submission.json"
actions_token="${GH_TOKEN:-}"
unset GH_TOKEN
umask 077
work="$(mktemp -d "$RUNNER_TEMP/edo-preflight.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
printf '[]\n' > "$work/local-archives.json"

eas() { env -u ASC_API_KEY_P8 pnpm exec eas "$@"; }

submit_preflight_archive() {
  export ASC_API_KEY_PATH="$work/app-store-connect.p8"
  node -e 'require("node:fs").writeFileSync(process.env.ASC_API_KEY_PATH,
    process.env.ASC_API_KEY_P8.replaceAll("\\n", "\n").trim() + "\n", {mode:0o600})'
  eas submit --platform ios --profile preflight "$@" --no-auto-testflight-setup --non-interactive
  rm -f -- "$ASC_API_KEY_PATH"
  unset ASC_API_KEY_PATH
}

require_current_main() {
  local remote
  remote="$(git ls-remote --exit-code origin refs/heads/main)"
  if [[ "${remote%%$'\t'*}" != "$TARGET" ]]; then
    echo "A newer main revision is available. Skipping this release."
    exit 0
  fi
}

require_current_main
build_env="$(node -e '
  const { env } = require("./eas.json").build.preflight;
  for (const [name, value] of Object.entries(env)) console.log(name + "=" + value);
')"
while IFS= read -r entry; do export "$entry"; done <<< "$build_env"
node scripts/check-preflight-env.cjs
message="Edo Preflight ${TARGET:0:12} (${GITHUB_RUN_ID:?})"

resolve_runtime() {
  env -u EXPO_TOKEN -u ASC_API_KEY_P8 -u ASC_API_KEY_ID -u ASC_API_ISSUER_ID \
    pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed \
    | jq -er '.runtimeVersion | select(test("^[0-9a-f]{40}$"))'
}

check_preview_profile() {
  eas env:pull preview --path "$work/preview.env" --non-interactive > "$work/preview.log"
  node scripts/check-preflight-env.cjs "$work/preview.env"
  test -z "$(git status --porcelain)"
}

read_submissions() {
  local offset=0 count
  : > "$work/submission-pages"
  while true; do
    eas submit:list --platform ios --limit 20 --offset "$offset" --json --non-interactive > "$work/page.json" || return
    jq -ec 'if type != "array" then error("Invalid EAS submissions") else
      map({id,platform,status,app:{id:.app.id},iosConfig:{ascAppIdentifier:.iosConfig.ascAppIdentifier},
           submittedBuild:(if .submittedBuild == null then null else {id:.submittedBuild.id} end)}) end' \
      "$work/page.json" >> "$work/submission-pages" || return
    count="$(jq -er 'length' "$work/page.json")" || return
    if (( count < 20 )); then break; fi
    offset=$((offset + count))
  done
  jq -cs 'add' "$work/submission-pages" > "$work/submissions.json"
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

plan() {
  jq -n --arg revision "$TARGET" --arg runtime "$runtime" --arg message "$message" --arg force "${FORCE_BUILD:-false}" \
    --arg runId "$GITHUB_RUN_ID" --arg reconciledRunId "${PREFLIGHT_RECONCILED_RUN_ID:-}" \
    --slurpfile localArchives "$work/local-archives.json" \
    --slurpfile builds "$work/builds.json" --slurpfile submissions "$work/submissions.json" \
    --slurpfile testflight "$work/testflight.json" --slurpfile trusted "$work/trusted.json" \
    '{revision:$revision,runtime:$runtime,message:$message,runId:$runId,reconciledRunId:$reconciledRunId,forceBuild:($force=="true"),
      localArchives:$localArchives[0],
      builds:$builds[0],submissions:$submissions[0],testFlight:$testflight[0],nativeBuildIds:$trusted[0]}' \
    | node scripts/preflight-plan.mts > "$work/plan.json"
}

read_exact_build() {
  local build_id="$1"
  [[ "$build_id" =~ ^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$ ]]
  eas build:view "$build_id" --json > "$work/build.json"
  jq -ec --arg id "$build_id" --arg revision "$TARGET" --arg runtime "$runtime" '
    if .id == $id and .gitCommitHash == $revision and .buildProfile == "preflight" and .runtime.version == $runtime
    then [.] else error("EAS build does not match the approved revision and Preflight runtime") end
  ' \
    "$work/build.json" > "$work/builds.json"
}

wait_for_build() {
  local build_id="$1" deadline=$((SECONDS + 5400))
  while true; do
    require_current_main
    read_exact_build "$build_id"
    case "$(jq -er '.status' "$work/build.json")" in
      FINISHED) return ;;
      NEW|IN_QUEUE|IN_PROGRESS) ;;
      *) echo "The exact EAS iOS build did not complete successfully." >&2; return 1 ;;
    esac
    (( SECONDS < deadline ))
    sleep 20
  done
}

recover_logged_submission() {
  local archive="$1" run revision digest jobs job log_ids ids
  run="$(jq -er '.runId' <<< "$archive")"
  revision="$(jq -er '.revision' <<< "$archive")"
  digest="$(jq -er '.archiveSha256' <<< "$archive")"
  # The archive loader has already approved the originating workflow and revision.
  jobs="$(GH_TOKEN="$actions_token" gh api --hostname github.com --method GET \
    "repos/$GITHUB_REPOSITORY/actions/runs/$run/jobs?filter=all&per_page=100" 2>/dev/null \
    | jq -er --arg run "$run" --arg revision "$revision" '
      select(.total_count == (.jobs | length))
      | [.jobs[] | select((.run_id | tostring) == $run and .head_sha == $revision
          and .name == "publish / local_native" and .status == "completed"
          and any(.steps[]?; .name == "Schedule the exact local archive for internal TestFlight"
            and .started_at != null and .conclusion != "skipped"))
          | .id | tostring | select(test("\\A[1-9][0-9]*\\z"))]
      | join("\n")
    ')" || return 0
  ids=""
  while IFS= read -r job; do
    [[ -n "$job" ]] || continue
    log_ids="$(GH_TOKEN="$actions_token" gh api --allow-escape-sequences --hostname github.com --method GET \
      "repos/$GITHUB_REPOSITORY/actions/jobs/$job/logs" 2>/dev/null \
      | head -c 33554432 | awk -v digest="$digest" '
        !sub(/^[0-9][0-9T:Z.\-]*Z /, "") { next }
        /^Edo Preflight submitting archive SHA-256 / {
          approved = ($0 == "Edo Preflight submitting archive SHA-256 " digest)
        }
        approved { print }
      ' | sed -nE 's|^Submission details: https://expo\.dev/accounts/webertim/projects/edo/submissions/([0-9a-f-]+)$|\1|p')" \
      || continue
    ids="$ids"$'\n'"$log_ids"
  done <<< "$jobs"
  ids="$(printf '%s\n' "$ids" | sort -u | sed '/^$/d')"
  [[ -n "$ids" ]] || return 0
  if [[ ! "$ids" =~ ^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$ ]]; then
    echo "Conflicting submission IDs in the approved Preflight release run." >&2
    return 1
  fi
  printf '%s\n' "$ids"
}

read_local_archives() {
  local archive id
  GH_TOKEN="${actions_token:?GitHub Actions read access is required.}" PREFLIGHT_LOCAL_RUNTIME="$runtime" \
    PREFLIGHT_LOCAL_SUBMITTED=false bash scripts/load-preflight-native-handoffs.sh > "$work/prepared.json"
  GH_TOKEN="$actions_token" PREFLIGHT_LOCAL_RUNTIME="$runtime" \
    PREFLIGHT_LOCAL_SUBMITTED=true bash scripts/load-preflight-native-handoffs.sh > "$work/submitted.json"
  jq -cs 'add | group_by(del(.submissionId)) | map(
    map(select(has("submissionId"))) as $submitted
    | if ($submitted|length) <= 1 then ($submitted[0] // .[0])
      else error("Conflicting EAS receipts for the same local archive") end
  )[]' "$work/prepared.json" "$work/submitted.json" > "$work/merged-archives.jsonl"
  while IFS= read -r archive; do
    if jq -e '.submissionId == null' <<< "$archive" >/dev/null; then
      id="$(recover_logged_submission "$archive")"
      if [[ -n "$id" ]]; then
        archive="$(jq -ce --arg id "$id" '. + {submissionId:$id}' <<< "$archive")"
      fi
    fi
    printf '%s\n' "$archive"
  done < "$work/merged-archives.jsonl" | jq -cs '.' > "$work/local-archives.json"
}

read_runtime_evidence() {
  printf '%s' "${TESTFLIGHT_EVIDENCE:?Fresh TestFlight evidence is required.}" > "$work/testflight.json"
  check_preview_profile
  runtime="$(resolve_runtime)"
  read_local_archives
  eas build:list --platform ios --channel preflight --runtime-version "$runtime" \
    --app-identifier studio.lightwork.edo --distribution store --limit 50 --json --non-interactive > "$work/builds.json"
  read_submissions
}

describe_local_ipa() {
  env -u EXPO_TOKEN -u ASC_API_KEY_P8 -u ASC_API_KEY_ID -u ASC_API_ISSUER_ID \
    bash scripts/describe-preflight-ipa.sh "$local_ipa" "$TARGET" "$runtime" "$GITHUB_RUN_ID"
}

if [[ "$1" == recover-local ]]; then
  runtime="$(resolve_runtime)"
  test "$runtime" = "$PREFLIGHT_LOCAL_RUNTIME"
  read_local_archives
  archive="$(jq -cer --arg run "$GITHUB_RUN_ID" --arg revision "$TARGET" '
    [.[] | select(.runId == $run and .revision == $revision)]
    | if length > 1 then error("Conflicting archives for this Preflight run")
      else .[0] // "" end
  ' "$work/local-archives.json")"
  if [[ -n "$archive" ]]; then printf 'local_archive=%s\n' "$archive" >> "$GITHUB_OUTPUT"; fi
  exit 0
fi

if [[ "$1" == build-local ]]; then
  test ! -e "$local_ipa"
  check_preview_profile
  require_preflight_channel true
  runtime="$(resolve_runtime)"
  test "$runtime" = "$PREFLIGHT_LOCAL_RUNTIME"
  local_build_plugin="$(pnpm bin -w)/eas-cli-local-build-plugin"
  test -x "$local_build_plugin"
  require_current_main
  EAS_LOCAL_BUILD_PLUGIN_PATH="$local_build_plugin" eas build \
    --platform ios --profile preflight --local --non-interactive --freeze-credentials \
    --output "$local_ipa" --message "$message"
  require_current_main
  test -z "$(git status --porcelain)"
  describe_local_ipa > "$work/draft.json"
  printf 'built=true\n' >> "$GITHUB_OUTPUT"
  exit 0
fi

if [[ "$1" == prepare-local ]]; then
  runtime="$(resolve_runtime)"
  test "$runtime" = "$PREFLIGHT_LOCAL_RUNTIME"
  describe_local_ipa > "$work/draft.json"
  node scripts/preflight-apple.mts > "$work/testflight.json"
  jq -ce --slurpfile archive "$work/draft.json" '
    if (.knownBuilds | type) != "array" then error("Invalid Apple build list") else . end
    | $archive[0] as $draft
    | if any(.knownBuilds[]; .platform == "IOS" and .marketingVersion == $draft.marketingVersion
           and .buildNumber == $draft.buildNumber)
      then error("Apple already knows this version and build number")
      else $draft + {preparedAt:.observedAt} end
  ' "$work/testflight.json" > "$work/approved-local.json"
  require_current_main
  cp "$work/approved-local.json" "$local_archive_file"
  printf 'ready=true\n' >> "$GITHUB_OUTPUT"
  exit 0
fi

if [[ "$1" == submit-local ]]; then
  runtime="$(resolve_runtime)"
  test "$runtime" = "$PREFLIGHT_LOCAL_RUNTIME"
  describe_local_ipa > "$work/draft.json"
  jq -e --slurpfile draft "$work/draft.json" 'del(.preparedAt) == $draft[0]' \
    "$local_archive_file" >/dev/null
  require_preflight_channel false
  node scripts/preflight-apple.mts > "$work/testflight.json"
  jq -e --slurpfile archive "$local_archive_file" '
    (.knownBuilds | type) == "array" and all(.knownBuilds[];
      .platform != "IOS" or .marketingVersion != $archive[0].marketingVersion
      or .buildNumber != $archive[0].buildNumber)
  ' "$work/testflight.json" >/dev/null || {
    echo "Apple already knows this version and build number or its build list is invalid." >&2
    exit 1
  }
  require_current_main
  archive_digest="$(jq -er '.archiveSha256' "$local_archive_file")"
  printf 'Edo Preflight submitting archive SHA-256 %s\n' "$archive_digest"
  FORCE_COLOR=0 FORCE_HYPERLINK=0 submit_preflight_archive --path "$local_ipa" --no-wait \
    | tee "$work/eas-submit.log"
  submission_id="$(sed -nE 's|^Submission details: https://expo\.dev/accounts/webertim/projects/edo/submissions/([0-9a-f-]+)$|\1|p' \
    "$work/eas-submit.log")"
  [[ "$submission_id" =~ ^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$ ]] || {
    echo "EAS did not return one verifiable submission ID. Inspect this run before retrying." >&2
    exit 1
  }
  jq -ce --arg id "$submission_id" '. + {submissionId:$id}' "$local_archive_file" > "$local_submission_file"
  printf 'submitted=true\n' >> "$GITHUB_OUTPUT"
  exit 0
fi

if [[ "$1" == verify-local ]]; then
  runtime="$(resolve_runtime)"
  test "$runtime" = "$PREFLIGHT_LOCAL_RUNTIME"
  if [[ -n "${PREFLIGHT_LOCAL_EXISTING:-}" ]]; then
    printf '%s\n' "$PREFLIGHT_LOCAL_EXISTING" > "$work/local-archive.json"
  else
    cp "$local_submission_file" "$work/local-archive.json"
  fi
  jq -se --arg runtime "$runtime" 'select(length == 1 and .[0].runtime == $runtime)' \
    "$work/local-archive.json" > "$work/local-archives.json"
  printf '[]\n' > "$work/builds.json"
  printf '[]\n' > "$work/trusted.json"
  build_number="$(jq -er '.buildNumber' "$work/local-archive.json")"
  jq -e '.submissionId != null' "$work/local-archive.json" >/dev/null || {
    originating_run="$(jq -er '.runId | select(test("^[1-9][0-9]*$"))' "$work/local-archive.json")"
    echo "The archive from run $originating_run has no confirmed EAS receipt. Inspect its upload before providing reconciled_run_id." >&2
    exit 1
  }
  require_preflight_channel false

  local_apple_plan() {
    read_submissions || return
    node scripts/preflight-apple.mts > "$work/testflight.json" || return
    plan || return
    jq -er '.action | select(. == "ota" or . == "verify-local")' "$work/plan.json"
  }

  action="$(local_apple_plan)"
  deadline=$((SECONDS + 1500))
  while [[ "$action" != ota ]]; do
    if (( SECONDS >= deadline )); then
      echo "Apple has not made the approved local build available. Inspect the originating submission before forcing a new build." >&2
      exit 1
    fi
    sleep 30
    require_current_main
    action="$(local_apple_plan)"
  done
  require_current_main
  printf 'Edo iOS build %s is available in internal TestFlight.\n' "$build_number" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

if [[ "$1" == ota ]]; then
  : "${PREFLIGHT_OTA_DIR:?The exported iOS bundle is required.}"
  test -s "$PREFLIGHT_OTA_DIR/metadata.json"
  printf '[]\n' > "$work/trusted.json"
  read_runtime_evidence
  test "$runtime" = "$PREFLIGHT_OTA_RUNTIME"
  require_preflight_channel false
  require_current_main
  plan
  test "$(jq -er '.action' "$work/plan.json")" = ota
  require_current_main
  eas update --branch preflight --platform ios --environment preview \
    --skip-bundler --input-dir "$PREFLIGHT_OTA_DIR" --message "$message" --non-interactive
  printf '%s\n' "$message published an iOS OTA update for $runtime." >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

if [[ "$1" == expo ]]; then
  cp "${PREFLIGHT_TRUSTED_FILE:?Verified native handoffs are required.}" "$work/trusted.json"
  read_runtime_evidence
  plan
  action="$(jq -er '.action' "$work/plan.json")"
  case "$action" in
    ota)
      : "${PREFLIGHT_OTA_DIR:?The iOS export destination is required.}"
      env -u EXPO_TOKEN pnpm exec expo export --platform ios --dump-sourcemap --output-dir "$PREFLIGHT_OTA_DIR"
      printf 'action=ota\nruntime=%s\n' "$runtime" >> "$GITHUB_OUTPUT"
      exit 0
      ;;
    build)
      printf 'action=build-local\nruntime=%s\n' "$runtime" >> "$GITHUB_OUTPUT"
      exit 0
      ;;
    verify-local)
      archive="$(jq -ce '.archive' "$work/plan.json")"
      printf 'action=verify-local\nruntime=%s\nlocal_archive=%s\n' "$runtime" "$archive" >> "$GITHUB_OUTPUT"
      exit 0
      ;;
    wait-for-build|submit|verify-delivery)
      build_id="$(jq -er '.buildId' "$work/plan.json")"
      ;;
    *) echo "Unrecognized Preflight release plan." >&2; exit 1 ;;
  esac
  [[ "$build_id" =~ ^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$ ]]
  native="$(jq -nc --arg id "$build_id" --arg revision "$TARGET" --arg runtime "$runtime" \
    '{id:$id,revision:$revision,runtime:$runtime}')"
  printf 'action=native\nnative=%s\n' "$native" >> "$GITHUB_OUTPUT"
  exit 0
fi

if [[ "$1" == await ]]; then
  test "$(jq -er '.revision' <<< "$PREFLIGHT_NATIVE")" = "$TARGET"
  runtime="$(resolve_runtime)"
  test "$(jq -er '.runtime' <<< "$PREFLIGHT_NATIVE")" = "$runtime"
  build_id="$(jq -er '.id' <<< "$PREFLIGHT_NATIVE")"
  wait_for_build "$build_id"
  require_current_main
  build="$(jq -ec --arg runtime "$runtime" --arg revision "$TARGET" '{
    id,runtime:$runtime,revision:$revision,marketingVersion:.appVersion,buildNumber:.appBuildVersion
  }' "$work/build.json")"
  printf 'action=submit\nbuild=%s\n' "$build" >> "$GITHUB_OUTPUT"
  exit 0
fi

if [[ "$1" != submit ]]; then
  echo "Expected a supported Preflight stage." >&2
  exit 1
fi
# This fresh runner never executes commands with Expo preview environment variables.
runtime="$(jq -er '.runtime | select(test("^[0-9a-f]{40}$"))' <<< "$PREFLIGHT_BUILD")"
test "$(jq -er '.revision' <<< "$PREFLIGHT_BUILD")" = "$TARGET"
test "$(resolve_runtime)" = "$runtime"
build_id="$(jq -er '.id' <<< "$PREFLIGHT_BUILD")"
printf '%s\n' "$(jq -nc --arg id "$build_id" '[$id]')" > "$work/trusted.json"
read_exact_build "$build_id"
jq -e \
  --arg version "$(jq -er '.marketingVersion' <<< "$PREFLIGHT_BUILD")" \
  --arg number "$(jq -er '.buildNumber' <<< "$PREFLIGHT_BUILD")" \
  '.status == "FINISHED" and .appVersion == $version and .appBuildVersion == $number' "$work/build.json" >/dev/null
require_preflight_channel false
did_submit=false
deadline=$((SECONDS + 1500))
while true; do
  node scripts/preflight-apple.mts > "$work/testflight.json"
  read_submissions
  plan
  action="$(jq -er '.action' "$work/plan.json")"
  if [[ "$action" == ota ]]; then
    printf 'Edo iOS build %s is available in internal TestFlight.\n' \
      "$(jq -er '.buildNumber' "$work/plan.json")" >> "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  if [[ "$action" == submit && "$did_submit" == false ]]; then
    require_current_main
    submit_preflight_archive --id "$build_id" --wait
    did_submit=true
  elif [[ "$action" != verify-delivery && "$action" != submit ]]; then
    echo "The exact EAS build is no longer eligible for TestFlight submission." >&2
    exit 1
  fi
  if (( SECONDS >= deadline )); then
    echo "The approved build has not appeared in Edo's internal TestFlight group." >&2
    exit 1
  fi
  sleep 30
done
