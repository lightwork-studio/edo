# Edo catalog infrastructure

OpenTofu provisions the private `edo-catalogs` R2 bucket and two GitHub environments. The
`catalog-production` environment supplies the nightly catalog data publisher. The
`catalog-worker-production` environment supplies the Worker version publisher. Both accept
only `main`. The existing Wrangler config owns Worker bindings and the custom domain.

Release CI deploys the existing production Worker `edo-catalog` only from a `main` commit
that landed through a merged pull request and passed CI on that exact commit. A direct push to
`main` is refused. Wrangler and its dependencies install from the lockfile in a step that has
no release credentials. The job uploads the version, then checks once more that the commit is
still the tip of `main` and sends the activation request immediately after that check. A
version for a superseded commit stays inactive. The nightly R2 publisher and staging Worker have
their own release paths.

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
  The CI credential only uploads and activates versions of the existing Worker. It doesn't
  change routes, custom domains, or `workers.dev` settings.
- For a fresh account, apply OpenTofu first so the bucket exists. Then create the Worker and
  attach `edo.timweb.app` once from a clean checkout of the current, CI-passing `main`
  commit, using a short-lived credential that can edit Workers and the zone's routes. Revoke
  that credential afterwards.

  ```sh
  git switch --detach origin/main
  pnpm install --frozen-lockfile
  pnpm exec wrangler deploy --config apps/catalog-edge/wrangler.jsonc --env=""
  ```

  Later changes to `routes`, `workers_dev`, or `preview_urls` in the Wrangler config need
  the same supervised step after they merge, with
  `pnpm exec wrangler triggers deploy --config apps/catalog-edge/wrangler.jsonc --env=""`.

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

Import each resource that already exists, once per state file. The loop reads the live
GitHub settings and skips anything GitHub doesn't have yet, so the same commands work for a
fresh repository and for state recovery. For a fresh Cloudflare account, leave out the bucket
import. GitHub assigns each branch-policy ID.

```sh
tf() { tofu -chdir=infra/catalog "$@"; }
tf import cloudflare_r2_bucket.catalogs "$TF_VAR_cloudflare_account_id/edo-catalogs/default"
for pair in catalog-production:EDO_R2_ACCOUNT_ID \
  catalog-worker-production:EDO_CLOUDFLARE_ACCOUNT_ID; do
  env="${pair%%:*}" variable="${pair#*:}"
  api="repos/lightwork-studio/edo/environments/$env"
  gh api "$api" --silent 2>/dev/null || continue
  tf import "github_repository_environment.catalog[\"$env\"]" "edo:$env"
  policy="$(gh api "$api/deployment-branch-policies" \
    --jq '.branch_policies[] | select(.type == "branch" and .name == "main") | .id')"
  if [ -n "$policy" ]; then
    tf import "github_repository_environment_deployment_policy.main[\"$env\"]" \
      "edo:$env:$policy"
  fi
  if gh api "$api/variables/$variable" --silent 2>/dev/null; then
    tf import "github_actions_environment_variable.account[\"$env\"]" "edo:$env:$variable"
  fi
done
tf plan -out="$EDO_STATE.tfplan"
```

The plan should show zero changes for every imported resource and create only what the import
step skipped. On the current Edo account that means no changes at all. Review the saved plan
before applying it with `tofu -chdir=infra/catalog apply "$EDO_STATE.tfplan"`. OpenTofu refuses
plans that delete the managed bucket or environments. Restore the original state backup before
applying from a replacement workstation.

Every plan also reads each environment's full list of deployment rules. It fails if either
environment allows anything other than the single `main` branch rule, for example a rule added
by hand in GitHub. Remove the extra rule in GitHub and plan again. Run a plan after changing
repository settings by hand to catch drift.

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
