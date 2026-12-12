# First-party sync protocol candidate

Edo uses the same protocol with a managed server and a self-hosted server. Release `0.1` is frozen in [`packages/contract/frozen/0.1`](../packages/contract/frozen/0.1) and has not shipped yet. The public catalog has its own release channels. User-authorized developer access belongs to the separate MCP surface.

## Connection and writes

| Request              | Candidate behavior                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /sync/hello`   | An authenticated device advertises releases and capabilities. The server picks a mutually supported release and returns the agreed features, the authenticated account binding, the account history lineage, and its current revision. If the account was restored, the server can also report the source lineage and backup revision.                                     |
| `POST /sync/history` | An authenticated device reads the same history metadata for recovery review. The reply contains no write features. The request leaves existing server negotiations intact.                                                                                                                                                                                                 |
| `POST /sync/push`    | The request names the negotiated release, current lineage, and ordered submissions. Each submission carries a stable `submissionId`, record kind and ID, and the base revision it observed. A put also carries its versioned record content.                                                                                                                               |
| `POST /sync/pull`    | The device asks for changes after its saved cursor on that lineage. The response gives an ordered page, the next cursor and a signal when more pages remain. The app commits the page and cursor together. Each page reports the current form of records changed since the cursor. Superseded versions can leave gaps. The next cursor equals the last delivered revision. |

The service obtains the account from the credential used for the request. Push and pull
include the negotiated account binding as an assertion in both directions. The server
checks it against the authenticated session. Before replaying work, the app checks the
binding saved for this diary, its lineage and its last observed revision. A changed binding,
changed lineage or lower revision stops uploads until the app downloads the new history
and reconciles it against the local diary and outbox. A download cursor belongs to one
account history. A terminal download page must reach at least the revision the peer
reported during negotiation. The server rejects requests beyond the current account revision.
The candidate gives a restored account history a fresh lineage and starts its revision
at the backup revision or higher.

Local edits remain usable during a connection failure. The local diary write and its outbox
entry belong to one SQLite transaction. Every retry uses the original submission ID for the
same intent. An accepted change returns its new revision. If the requested state is already
stored, the server records a receipt with the existing revision. The app can safely process
the same receipt again. A conflict returns the current revision and retained value when
available. Rejected submissions require a visible action, and retryable ones keep their
queue position and data.

## Records and old clients

A meal and a recipe each travel as one record. Nested item IDs let an app compare its original, local, and server copies. The quantity and nutrition captured for an item move together. The other records carry custom foods, meal templates, favourites, nutrition targets and weigh-ins. A favourite has a canonical JSON pair of provider and source ID as its record identity. IDs already stored in the diary can travel when their records fit the sync envelope. Public catalog lookups and private captured values can therefore evolve independently.

An older decoder retains unknown JSON fields and opaque record kinds when reading newer data. For a write, the server must preserve fields outside the writer's release. The version-specific application layer owns that merge, including nested items identified by ID. Only kinds defined in the negotiated release may be submitted. A peer with no compatible release or without the `write-records` feature keeps its local queue and reports an action the user can take.

The server compares the expected revision and stores record changes and receipts in the
same transaction. Only a change to the stored record or tombstone allocates a new revision.
For a normal stale write, the device may automatically rebase independent fields. An edit
against a deletion or two edits of the same field need grouped review. A returned record
revision below the edit's base signals a history mismatch. The device keeps the pending
edit for recovery. After ordinary conflict review, the next submission uses the latest
reviewed revision so another device's intervening write triggers a new check.

## Frozen releases

Each release the app and server define is frozen before it ships. `pnpm contract:freeze <release>` writes three things:

- the record descriptions, message descriptions and rules into `packages/contract/frozen/<release>/contract.json`
- example messages into `examples.json`
- a self-contained copy of the [historical peer](../packages/contract/peer/peer.ts) into `packages/contract/history/<release>/`

[`registry.json`](../packages/contract/frozen/registry.json) records a SHA-256 digest of each file. The server projector validates record content from the same descriptions ([`records.ts`](../packages/contract/src/records.ts)). [Frozen release tests](../packages/contract/test/frozen.test.ts) fail when the current definitions no longer produce a frozen copy, or when an example no longer passes the current decoders.

The [release matrix](../packages/sync/test/release-registry.test.ts) is derived from the registry. Each archived peer runs against every server configuration this build supports, over HTTP and SQLite, and checks every request and reply against its frozen copy. It also exchanges records with today's sync client and device journal. A later release that no server offers must be refused without a write. An archived peer keeps fields that a later release adds to a record and may repeat them unchanged, but it rejects values outside its own ranges. A later release can add record kinds and optional fields, but cannot widen the values of an existing field.

[`frozen-paths.json`](../frozen-paths.json) lists the frozen paths and the shipped releases. `pnpm check:frozen` runs in `pnpm check` and compares the frozen files with the base branch. For pull requests, CI first runs the base branch's copy of the check, before installing anything from the pull request. Changes to the CI workflow still need their own review, because a pull request runs its own copy of the workflow. Until a release is listed under `shipped`, a change to its frozen files only produces a warning, and `pnpm contract:freeze <release> --refreeze` replaces them. Once it is listed, its files can never change.

## Before publishing a release

Exercise the app and server with the same release, a previous client against a newer server, and a client that has no common release. Include lost responses, interrupted pages, deletions, change receipts, stale writes, older backups, and server moves. Confirm that older-client edits preserve unknown fields when the server stores them. Use synthetic fixtures and keep those fixtures fixed after publication.

The HTTP compatibility test uses the candidate and an unpublished test release with an extra field and capability. It verifies an older client's write preserves the field, a newer client falls back to the current server, and disjoint releases leave the account revision unchanged. [HTTP compatibility tests](../apps/sync-node/test/sync-http.test.ts)

The [negotiation matrix](../packages/sync/test/compatibility-matrix.test.ts) runs the shared sync client and device journal against the HTTP service and SQLite store for each pair below. Release `0.1` is the only release that the client and server define, so `0.1` with `0.1` is the only supported pair. `0.2` and the read-only server are unpublished test profiles. The matrix server stores `0.2` writes with the `0.1` record projector, so the `0.2` rows check negotiation and the client write path, not `0.2` records. A separate case confirms that the shipped projector refuses `0.2` writes.

| Client offers | Server offers   | Result                              |
| ------------- | --------------- | ----------------------------------- |
| `0.1`         | `0.1`           | Writes on `0.1` (supported)         |
| `0.1`         | `0.2`, `0.1`    | Writes on `0.1`                     |
| `0.1`         | `0.2` only      | Refused                             |
| `0.1`         | read-only `0.1` | Read only                           |
| `0.2`, `0.1`  | `0.1`           | Writes on `0.1`                     |
| `0.2`, `0.1`  | `0.2`, `0.1`    | Writes on `0.2`                     |
| `0.1`, `0.2`  | `0.2`, `0.1`    | Writes on `0.2` (server preference) |
| `0.2`, `0.1`  | `0.2` only      | Writes on `0.2`                     |
| `0.2`, `0.1`  | read-only `0.1` | Read only                           |
| `0.2` only    | `0.1`           | Refused                             |
| `0.2` only    | `0.2`, `0.1`    | Writes on `0.2`                     |
| `0.2` only    | `0.2` only      | Writes on `0.2`                     |
| `0.2` only    | read-only `0.1` | Refused                             |

Read-only and refused pairs keep the pending edit and its local value and leave the account revision unchanged. In a refused row, the device first binds with a compatible build and prepares its edit. The refused hello ends that server session, so the earlier connection has to reconnect. A writable compatible build then sends the same attempt. This matrix uses unpublished test profiles to exercise negotiation. Frozen releases are covered by the release matrix above. Neither matrix covers the mobile app, which does not yet use the sync client.

A [restart test](../packages/sync/test/tombstone-restart.test.ts) loses a deletion reply, reopens the server and device SQLite files, and then sends a stale edit from a second device. That device keeps its value for review, cannot revive the deleted ID and can accept the deletion. The tombstone does not appear in another account with the same lineage name.

The account credential and pairing flow, the retention of submission receipts, and the rule for two different nutrition targets saved for the same day on disconnected devices need decisions before managed rollout. The backup format and offline SQLite migrations have their own versions.
