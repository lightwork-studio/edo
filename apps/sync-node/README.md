# Edo development server

Publish the reviewed BLS catalog to a local folder, then start the loopback preview.

```sh
EDO_CATALOG_ROOT=/absolute/path/catalogs pnpm dev:sync
```

Use `http://127.0.0.1:8787/catalog-preview/bls/active.json` for the current release.
Download the immutable manifest through `releases/<manifest-sha256>.json` and the SQLite
file through `artifacts/<artifact-sha256>.sqlite` at the same prefix. Immutable paths
require prior activation. The response carries the BLS license and source attribution.

Open Food Facts files use the same manifest and artifact routes under
`/catalog-preview/open-food-facts`. The response links to the ODbL and the Open Food Facts data
page. `GET /catalog-preview/open-food-facts/barcodes/<code>` returns products from a verified
release with a link to the exact immutable manifest. A cold lookup waits while the first
catalog verifies. The reader keeps serving its current release while it verifies replacements.

Lookups use the local catalog by default. Set `EDO_LIVE_OPEN_FOOD_FACTS=1` to allow an explicit
live fallback for unknown barcodes. Keep the catalog folder under control of the catalog publisher
and leave the default loopback binding in place.

## Account sync candidate

For local integration tests, pass a sync store and an authenticator to `createHealthServer`.
The store requires a record projector. Pass `applyRecordContent` to `openSyncStore` to
validate diary records and preserve fields that a newer release wrote. The development
entry point serves health and the optional
catalog preview. Account sync becomes available when the caller supplies an authenticator.

Use `GET /health` for process liveness. `GET /ready` or `HEAD /ready` checks the configured
sync database's file identity, local write access and required SQLite schema. An exclusive SQLite
lock returns unavailable immediately. The response contains only the readiness status.

The server rechecks authorization after reading a request. After a restart, the device
negotiates again and can retry the same submission ID against its receipt in SQLite. An
accepted change advances the account revision. A pull returns the current records and
tombstones, so superseded revisions can leave gaps.
A favourite can be re-added under its existing provider and source ID after the client
has pulled the current deletion revision. Stale changes leave the deletion in place.

Requests can be up to 768 KiB and replies up to 1 MiB. A conflict can report a record ID
and revision with its content marked unavailable if the reply would otherwise exceed
the limit. The server retains each terminal receipt in its private database. Receipt
retention remains open for managed rollout.

## Inspect a sync snapshot

Use a closed, standalone copy stored in a private directory.

```sh
pnpm --silent --filter @edo/sync-node verify-snapshot /path/to/snapshot.sqlite
```

The command checks the current sync schema, SQLite integrity, account revisions, meal item
ownership and terminal receipts. An account revision must be reachable by pull, and every
ownership claim must point to a live meal containing that item. Receipt bodies must name
their stored submission ID and contain an outcome the store can persist. The command opens
the snapshot read-only and prints a status or a diagnostic for the failed check.

## Create a sync backup

On a Linux sync host, choose a new directory under a private backup location on the local
filesystem. Pass the server's database path so SQLite finds its live journal. The server
can continue accepting writes while SQLite copies its database.

```sh
pnpm --silent --filter @edo/sync-node create-backup /path/to/live.sqlite /private/backups/edo-01
pnpm --silent --filter @edo/sync-node verify-snapshot /private/backups/edo-01/snapshot.sqlite
```

The command stages and verifies the standalone copy, then makes `snapshot.sqlite` visible
as a complete file and flushes the completed directory to disk.
The snapshot contains private account data, including each saved revision and lineage. The
directory and snapshot use private permissions. A retry needs a new directory name if the
previous command left a destination directory. After an interruption, check whether that
directory contains a verified snapshot before deciding which copy to retain. An interrupted
process can also leave a private `.edo-sync-backup-*` staging directory. Inspect or remove it
after confirming that the backup process has exited.
