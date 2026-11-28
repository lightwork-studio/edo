import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const repo = "lightwork-studio/edo";
const environment = "catalog-worker-production";
const worker = "edo-catalog";
const secret = "EDO_CATALOG_WORKER_DEPLOY_TOKEN";
const tagPattern = /^[0-9a-f]{32}$/;
const tokenPattern = /^[A-Za-z0-9_-]{32,}$/;

function gh(args, input) {
  const result = spawnSync("gh", args, { encoding: "utf8", input, timeout: 30_000 });
  if (result.status !== 0) {
    throw new Error(`GitHub rejected ${args[0]} for Edo or gh could not run.`);
  }
  return result.stdout;
}

async function cloudflare(token, path, payload) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method: payload ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({}));
  return {
    status: response.status,
    result: body.success ? body.result : undefined,
    errors: body.errors
      ?.map((error) => String(error.message ?? "").replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]"))
      .join("; "),
  };
}

async function get(token, path) {
  const { status, result } = await cloudflare(token, path);
  if (result === undefined) {
    throw new Error(`Cloudflare rejected ${path} with HTTP ${status}.`);
  }
  return result;
}

async function rotate(bootstrapFile) {
  const inventoryToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!bootstrapFile || !tokenPattern.test(inventoryToken ?? "")) {
    throw new Error(
      "Pass the bootstrap token file and set CLOUDFLARE_API_TOKEN to a Workers read credential.",
    );
  }
  const github = `repos/${repo}/environments/${environment}`;
  const account = gh([
    "api",
    `${github}/variables/EDO_CLOUDFLARE_ACCOUNT_ID`,
    "--jq",
    ".value",
  ]).trim();
  if (!tagPattern.test(account)) {
    throw new Error("The production environment must have a valid Cloudflare account ID.");
  }
  const policy = JSON.parse(gh(["api", `${github}/deployment-branch-policies`]));
  if (
    policy.total_count !== 1 ||
    policy.branch_policies?.[0]?.type !== "branch" ||
    policy.branch_policies[0].name !== "main"
  ) {
    throw new Error("The Worker environment must allow exactly the main branch.");
  }

  const base = `/accounts/${account}`;
  const scripts = `${base}/workers/scripts`;
  const inventory = await get(inventoryToken, scripts);
  const tag = inventory.find((entry) => entry.id === worker)?.tag;
  if (
    !tagPattern.test(tag ?? "") ||
    !inventory.some((entry) => entry.id === "edo-catalog-staging")
  ) {
    throw new Error("The selected account must contain both existing Edo Workers.");
  }
  const bootstrap = (await readFile(bootstrapFile, "utf8")).trim();
  if (!tokenPattern.test(bootstrap))
    throw new Error("The bootstrap token file has an invalid format.");
  const groups = await get(bootstrap, `${base}/tokens/permission_groups`);
  const editor = groups.filter(
    (group) =>
      group.name === "Individual Workers Editor" &&
      group.is_selectable &&
      group.scopes.includes("com.cloudflare.edge.worker.script"),
  );
  if (editor.length !== 1 || !tagPattern.test(editor[0].id)) {
    throw new Error(
      "Cloudflare did not return a unique Individual Workers Editor permission group.",
    );
  }

  const expires = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  // A timeout or unreadable reply can still mean Cloudflare created the token.
  const issued = cloudflare(bootstrap, `${base}/tokens`, {
    name: `edo-catalog-github-${new Date().toISOString().slice(0, 10)}`,
    expires_on: expires,
    policies: [
      {
        effect: "allow",
        permission_groups: [{ id: editor[0].id }],
        resources: {
          [`com.cloudflare.api.account.${account}`]: {
            [`com.cloudflare.edge.worker.script.${tag}`]: "*",
          },
        },
      },
    ],
  }).catch((error) => ({ status: `unknown (${error.name})` }));
  const { status, result: token, errors } = await issued;
  if (!tokenPattern.test(token?.value ?? "") || !tagPattern.test(token?.id ?? "")) {
    throw new Error(
      `Cloudflare issuance failed with HTTP ${status}${errors ? ` (${errors})` : ""}. Check Account API Tokens before retrying.`,
    );
  }

  try {
    await get(token.value, `${scripts}/${worker}/versions`);
    const other = await cloudflare(token.value, `${scripts}/edo-catalog-staging/versions`);
    if (![401, 403, 404].includes(other.status)) {
      throw new Error("The new credential was not denied access to the staging Worker.");
    }
    gh(["secret", "set", secret, "--repo", repo, "--env", environment], token.value);
  } catch (error) {
    throw new Error(
      `New Cloudflare token ${token.id} was issued but setup failed. Check or revoke it before retrying. ${error.message}`,
    );
  }
  console.log(
    `Installed ${secret} in ${environment}. Cloudflare token ${token.id} expires ${expires}.`,
  );
}

try {
  await rotate(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
