# Open Food Facts catalog refresh

Edo produces one German-market SQLite catalog and a manifest per release. The full import
establishes the baseline. Incremental imports use the Open Food Facts
[delta index](https://static.openfoodfacts.org/data/delta/index.txt), which lists retained
gzip files of changed product records. The baseline and all delta releases use the same
SQLite schema, nutrition mapping and attribution.

## Bootstrap or reconcile

In a separate catalog root, record the latest end timestamp from the delta index and the
current full export's ETag before the next full export is generated. The delta timestamp is
the bootstrap checkpoint. Wait for a new full export with a changed ETag as well as a later
Last-Modified, so republishing the previous file does not count as a new baseline.

```sh
pnpm --filter @edo/off-import run refresh "$CATALOG_ROOT"
pnpm --filter @edo/off-import run delta "$CATALOG_ROOT" "$BOOTSTRAP_UNIX_SECONDS"
```

Use a checkpoint that predates the start of the full export. The full export's HTTP
Last-Modified describes the published file, so it cannot establish that checkpoint by
itself. Choose the delta window adjacent to the full export. Its start must match the
checkpoint and its end must be at or after the full export's Last-Modified. Starting with an
earlier closed window could replay a product that had already been removed by the time of the
full export.

After bootstrapping, run this for both scheduled refreshes and retries:

```sh
pnpm --filter @edo/off-import run delta "$CATALOG_ROOT"
```

The importer verifies the active manifest and SQLite artifact, then applies contiguous
windows in chronological order to a private copy. Each changed record is re-evaluated for
the German catalog. Validation checks SQLite integrity, indexes, foreign keys and row counts
before activating the new manifest. An interrupted or rejected batch leaves the prior manifest
and checkpoint active. A retry clears the previous job's private `.delta-work` scratch.

The delta manifest records the end timestamp in `source.lastModified` and in its
`off-delta-v1` release identifier. Its source SHA-256 covers the receipt containing the parent
manifest checksum, the applied window, and each downloaded file's URL, checksum and size.
Receipts are retained at `open-food-facts/delta-sources/<source-sha256>.json`.
The accepted count describes the complete output catalog. Rejected and skipped counts
describe rows processed in the delta batch.

Reconcile periodically from a full export because hard deletions can disappear without a delta
record. A gap beyond the retained window also requires a fresh baseline. If a delta release
needs to be rolled back, use `pnpm --filter @edo/off-import run restore "$CATALOG_ROOT"
"$MANIFEST_SHA256"` with a previously activated release, then rerun the delta importer. If the
restored release is a full snapshot, reuse its recorded bootstrap checkpoint or establish a
fresh baseline. Restore a full release before reverting server code to a version that predates
delta support. A reconciled scratch root contains only its new Open Food Facts releases. Publish
that provider's verified release into the existing catalog store, preserving BLS and the known
Open Food Facts history.

## GitHub Actions and Cloudflare

[Catalog infrastructure](catalog-infrastructure.md) describes where the private R2 bucket
`edo-catalogs`, the `main`-only `catalog-production` environment and its
`EDO_R2_ACCOUNT_ID` variable are managed. It also covers Worker CI setup and credential
rotation. Production publication also requires `main` to be protected with pull requests and
the repository's existing check. The infrastructure configuration also writes the publisher's
R2 key into the environment secrets `EDO_R2_ACCESS_KEY_ID` and `EDO_R2_SECRET_ACCESS_KEY`.

Seed Open Food Facts from a locally verified delta release with the AWS CLI installed and R2
credentials in the shell environment. GitHub never returns the publisher's key, so seeding and
rollback use a separate short-lived R2 key with Object Read & Write on `edo-catalogs` only;
delete it afterwards.

```sh
node apps/catalog-edge/publish.ts publish open-food-facts "$CATALOG_ROOT" empty
```

A reviewed BLS release uses provider `bls` and an additional argument containing the exact
artifact SHA-256 recorded during review. Use `empty` only for the first publication of a
provider. To roll back, set `EDO_CATALOG_PRODUCTION_ENABLED=false` in the
`catalog-production` environment and wait for any active refresh jobs to finish.
Prepare the desired catalog locally and pass the active
manifest's SHA-256 in place of `empty`. Obtain the SHA-256 from the provider's R2 `state.json`
if the active manifest is unreadable. Keep refresh paused until the cause is fixed or a fresh
baseline is seeded so the job does not replay the same bad deltas.

After seeding, and once the infrastructure configuration has written the publisher's key,
set `EDO_CATALOG_PRODUCTION_ENABLED=true` in the `catalog-production` environment variables to
enable the publish step. Define this switch only in that environment. The previous repository-level `EDO_CATALOG_REFRESH_ENABLED`
variable can be removed.
Run **Refresh Open Food Facts catalog** manually once on `main` to verify the schedule's path.
Subsequent runs are scheduled for 04:17 UTC. The job restores the prior manifest and artifact
from R2, then applies retained deltas. It verifies newly written immutable objects before
updating publication state using a conditional write. The Worker exposes only catalog objects
listed in that state, including earlier published releases. A source checkpoint over 72 hours old
fails the job, so GitHub Actions failure notifications can surface stalled publication when the
job runs. If nightly runs stop appearing, check whether GitHub disabled the schedule after
repository inactivity. Re-enable the workflow and dispatch it on the current `main`.

The nightly run log identifies the source release and time, active manifest digest, and
artifact digest. A changed run records `activationConfirmedAt` after the conditional R2
write succeeds or the publisher confirms the exact attempted state after a write error.
After an unconfirmed activation, check the currently published release before deciding how
to retry. An unchanged run checks that the publication ETag still matches the
release it read and reports the source metadata with a null confirmation time. A previously
recorded confirmation remains the reference for that activation. If the publication changed while
the job was running, retry from the current active release after reviewing the intervening change.

Check the published Open Food Facts source independently of GitHub Actions from the repo root.
The command reads the public manifest and exits nonzero when the source is stale, the timestamp
is missing or in the future, or the manifest cannot be read.

The **Check published Open Food Facts freshness** workflow runs the same read-only
check every three hours starting at 01:43 UTC and on demand from `main`. It can surface a stale release even if
the publisher did not run. It uses the public endpoint without Cloudflare or R2
credentials and records the source age, release and artifact in the Actions summary.

```sh
set -o pipefail
curl --fail --silent --show-error --max-time 20 \
  https://edo.timweb.app/catalog-preview/open-food-facts/active.json |
  node apps/catalog-edge/off-source-status.ts
```

The output includes the published release, artifact digest, row count, source time and observed
time. Use the recorded source time to check freshness. The manifest does not record the time
that R2 activated the release.

Each new Open Food Facts publication also records the SHA-256 of its barcode lookup index in
the same publication state. The Worker checks registered index bytes before reading barcode
shards. Existing releases created before this metadata remain readable.
Use the current publisher for data rollbacks. An earlier publisher writes legacy state and
removes existing index registrations. Republish the verified release with the current
publisher and the existing conditional state update to restore its registration.

The Worker serves the current manifests, immutable artifacts, and barcode lookups under
`/catalog-preview/` at `edo.timweb.app`. Deploy the staging Worker with
`wrangler deploy --config apps/catalog-edge/wrangler.jsonc --env staging` and verify its active
manifest, SQLite digest, and a known barcode. After those checks, merge the change. The
[catalog Worker workflow](catalog-infrastructure.md#activate-and-verify) publishes production
from the checked `main` revision. The production custom domain is attached once during
[bootstrap](catalog-infrastructure.md#bootstrap-access). Keep previous releases in R2 so they can
be republished if an update fails.

Each Worker isolate reuses `state.json` for up to 30 seconds, so a newly published release is
served within that time. Objects whose key names their release or SHA-256 (release manifests,
barcode indexes and shards) are kept in the Cloudflare edge cache for one day, and each isolate
also keeps the parsed manifest and barcode index of its four most recent releases. The Worker
checks the size and digest of every cached copy before use and caches only objects that passed
the same checks when read from R2. The `CATALOG_LIMITER` binding allows 60 barcode lookups and
60 SQLite artifact downloads per minute for each client address (IPv6 addresses by /64), and
answers above that with HTTP 429, `Retry-After: 60` and `{"status":"rate-limited"}` for lookups.
Manifests and conditional artifact requests answered with 304 are not limited. If the limiter
itself fails, requests are served unlimited, and the account's spending limit bounds the cost.
The edge cache
is unavailable on `workers.dev`, so the staging Worker reads R2 on every request.
