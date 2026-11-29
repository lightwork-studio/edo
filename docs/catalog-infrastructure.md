# Edo catalog infrastructure

The private `edo-catalogs` R2 bucket and the GitHub environments `catalog-production`,
`catalog-worker-production` and `edo-preflight`, with their `main`-only branch rules and
variables, are declared in the Lightwork infrastructure repository and applied by the
maintainer. Change them there, not in the Cloudflare dashboard or GitHub settings. The
switches `EDO_CATALOG_PRODUCTION_ENABLED`, `EDO_CATALOG_WORKER_DEPLOY_ENABLED` and
`EDO_PREFLIGHT_ENABLED` are created there but flipped directly in GitHub.

The `catalog-production` environment supplies the nightly catalog data publisher. The
`catalog-worker-production` environment supplies the Worker version publisher. The existing
Wrangler config owns Worker bindings and the custom domain.

Release CI deploys the existing production Worker `edo-catalog` only from a `main` commit
that landed through a merged pull request and passed CI on that exact commit. A direct push to
`main` is refused. Wrangler and its dependencies install from the lockfile in a step that has
no release credentials. The job uploads the version, then checks once more that the commit is
still the tip of `main` and sends the activation request immediately after that check. A
version for a superseded commit stays inactive. The nightly R2 publisher and staging Worker have
their own release paths.

## Bootstrap access

- The existing production and staging Workers must already exist in the Edo Cloudflare account.
  The CI credential only uploads and activates versions of the existing Worker. It doesn't
  change routes, custom domains, or `workers.dev` settings.
- For a fresh account, apply the infrastructure repository's Edo configuration first so the
  bucket exists. Then create the Worker and attach `edo.timweb.app` once from a clean checkout
  of the current, CI-passing `main` commit, using a short-lived credential that can edit
  Workers and the zone's routes. Revoke that credential afterwards.

  ```sh
  git switch --detach origin/main
  pnpm install --frozen-lockfile
  pnpm exec wrangler deploy --config apps/catalog-edge/wrangler.jsonc --env=""
  ```

  Later changes to `routes`, `workers_dev`, or `preview_urls` in the Wrangler config need
  the same supervised step after they merge, with
  `pnpm exec wrangler triggers deploy --config apps/catalog-edge/wrangler.jsonc --env=""`.

## Install or rotate the Worker credential

From Cloudflare **Manage Account → Account API Tokens**, create a short-lived account-owned
token with **Account API Tokens Write** on the Edo account. Use Node 24 and the GitHub CLI,
signed in as a repository admin for `lightwork-studio/edo` that can set environment secrets:
the script creates the Cloudflare token before it writes the GitHub secret. Pass the token in a
private file and use a Workers metadata-read credential as `CLOUDFLARE_API_TOKEN` for this step.

```sh
node infra/catalog/rotate-worker-token.mjs "$BOOTSTRAP_TOKEN_FILE"
```

The command issues a 90-day account-owned Editor token scoped to `edo-catalog`, checks that
it can read versions there and is denied access to `edo-catalog-staging`, and sends it to
the `EDO_CATALOG_WORKER_DEPLOY_TOKEN` secret in the Worker environment. Keep the token ID
and expiry for the next rotation. Revoke the bootstrap token and remove its temporary file
after setup.

The previous Worker token stays valid until you revoke it, but GitHub can't return its value,
so recovery issues a new token rather than restoring the old one. After rotating, request a
deployment and confirm it activated. Then revoke the previous token ID in Cloudflare. If the
replacement can't deploy, revoke the replacement, fix the cause, and run the command again.

For the R2 publisher, use a separate Cloudflare R2 credential with Object Read & Write on
`edo-catalogs` and set `EDO_R2_ACCESS_KEY_ID` and `EDO_R2_SECRET_ACCESS_KEY` in
`catalog-production`. See [catalog refresh operations](open-food-facts-refresh.md) for its
independent enable switch and recovery procedure.

## Activate and verify

After this workflow lands on `main`, enable it and request a deployment for the current
checked revision.

```sh
gh variable set EDO_CATALOG_WORKER_DEPLOY_ENABLED --repo lightwork-studio/edo \
  --env catalog-worker-production --body true
gh workflow run catalog-worker.yml --repo lightwork-studio/edo --ref main
```

Confirm the Actions run uses the intended SHA and check the live
[catalog manifest](https://edo.timweb.app/catalog-preview/open-food-facts/active.json).
Future pull requests merged into `main` deploy automatically once their CI passes. A fork
pull request only runs ordinary CI and receives no Worker deploy credential.

Routine production releases go only through this workflow. Run Wrangler against production
from a workstation only for the Worker creation and trigger changes described under
[bootstrap access](#bootstrap-access).

To pause publishing, set `EDO_CATALOG_WORKER_DEPLOY_ENABLED` to `false` and let any active
publish finish or cancel it. With publishing paused, use Cloudflare's Worker version
rollback for a code regression. Merge the revert or fix to `main` before setting the
variable back to `true`, because the next deployment publishes the current `main` commit. Catalog files live in R2 and follow the separate
[catalog rollback procedure](open-food-facts-refresh.md).
