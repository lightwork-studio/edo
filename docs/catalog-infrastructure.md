# Edo catalog infrastructure

OpenTofu provisions the private `edo-catalogs` R2 bucket and two GitHub environments. The
`catalog-production` environment supplies the nightly catalog data publisher. The
`catalog-worker-production` environment supplies the Worker version publisher. Both accept
only `main`. The existing Wrangler config owns Worker bindings and the custom domain.

Release CI uploads a version and activates it only after CI has passed on that exact commit
and the commit is still the tip of `main`. It uses the existing production Worker
`edo-catalog`. The nightly R2 publisher and staging Worker have their own release paths.

## Bootstrap access

- Use OpenTofu 1.13, Node 24, and the GitHub CLI. Run provisioning from an owner-controlled
  workstation with one backed-up state path outside the checkout.
- Authenticate GitHub CLI as a repository admin for `lightwork-studio/edo`. OpenTofu needs
  access to manage GitHub environments, their deployment branch rules, and Actions variables.
  The credential installation step also needs permission to set environment secrets.
- Set `CLOUDFLARE_API_TOKEN` to a Cloudflare account token for the Edo account. R2 storage
  read suffices for adopting the existing bucket and checking drift. Creating a bucket from
  scratch requires R2 storage write.
- The existing production and staging Workers must already exist in that Cloudflare account.
  For a fresh account, provision the bucket first and use Wrangler once with a bootstrap
  credential that can create Workers. Attach `edo.timweb.app` to the production Worker
  using the Wrangler config and permission to write routes for the zone. The CI credential
  will only deploy versions of the existing Worker.

## Adopt the existing deployment

Use an absolute state path on a protected disk. Back up the state separately and keep
`EDO_STATE` pointing to that same path from each checkout. Record the Edo Cloudflare account
ID in your operator configuration and use that same value for each plan. The examples use Bash.

```sh
export EDO_STATE="${XDG_STATE_HOME:-$HOME/.local/state}/edo/catalog.tfstate"
mkdir -p "$(dirname "$EDO_STATE")"
export GITHUB_TOKEN="$(gh auth token)"
export TF_VAR_cloudflare_account_id="<Edo Cloudflare account ID>"
tofu -chdir=infra/catalog init -backend-config="path=$EDO_STATE"
```

Import each existing resource once. For a fresh account or an environment that still needs
creation, skip the corresponding import. The branch-policy ID is assigned by GitHub.

```sh
main_policy="$(gh api \
  repos/lightwork-studio/edo/environments/catalog-production/deployment-branch-policies \
  --jq '.branch_policies[] | select(.type == "branch" and .name == "main") | .id')"
tofu -chdir=infra/catalog import cloudflare_r2_bucket.catalogs \
  "$TF_VAR_cloudflare_account_id/edo-catalogs/default"
tofu -chdir=infra/catalog import 'github_repository_environment.catalog["catalog-production"]' \
  edo:catalog-production
tofu -chdir=infra/catalog import \
  'github_repository_environment_deployment_policy.main["catalog-production"]' \
  "edo:catalog-production:$main_policy"
tofu -chdir=infra/catalog import 'github_actions_environment_variable.account["catalog-production"]' \
  edo:catalog-production:EDO_R2_ACCOUNT_ID
tofu -chdir=infra/catalog plan -out="$EDO_STATE.tfplan"
```

Expect zero changes to the imported bucket, environment, branch policy, and account ID.
The first plan also creates the Worker environment, its `main` policy, and its account ID
variable. Review the saved plan before applying it with
`tofu -chdir=infra/catalog apply "$EDO_STATE.tfplan"`. OpenTofu refuses plans that delete
the managed bucket or environments. Restore the original state backup before applying
from a replacement workstation. If state recovery requires reimporting the Worker
environment, use the same three GitHub import commands with `catalog-worker-production`,
its own branch-policy ID, and `EDO_CLOUDFLARE_ACCOUNT_ID`.

## Install or rotate the Worker credential

From Cloudflare **Manage Account → Account API Tokens**, create a short-lived account-owned
token with **Account API Tokens Write** on the Edo account. Pass it in a private file and
use a Workers metadata-read credential as `CLOUDFLARE_API_TOKEN` for this step.

```sh
node infra/catalog/rotate-worker-token.mjs "$BOOTSTRAP_TOKEN_FILE"
```

The command issues a 90-day account-owned Editor token scoped to `edo-catalog`, checks that
it can read versions there and is denied access to `edo-catalog-staging`, and sends it to
the `EDO_CATALOG_WORKER_DEPLOY_TOKEN` secret in the Worker environment. Keep the token ID
and expiry for the next rotation. Revoke the bootstrap token and remove its temporary file
after setup. After a successful deployment using the replacement, revoke the previous Worker
token ID in Cloudflare.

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
Future successful pushes to `main` deploy automatically. A fork pull request only runs
ordinary CI and receives no Worker deploy credential.

To pause publishing, set `EDO_CATALOG_WORKER_DEPLOY_ENABLED` to `false` and let any active
publish finish or cancel it. With publishing paused, use Cloudflare's Worker version
rollback for a code regression. Catalog files live in R2 and follow the separate
[catalog rollback procedure](open-food-facts-refresh.md).
