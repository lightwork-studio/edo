import { appendFile, readFile } from "node:fs/promises";

const repository = "lightwork-studio/edo";
const worker = "edo-catalog";
const shaPattern = /^[0-9a-f]{40}$/;
const versionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface ReleaseEvent {
  workflow_run?: {
    event?: string;
    conclusion?: string;
    head_branch?: string;
    head_sha?: string;
    head_repository?: { full_name?: string };
  };
}

interface PullRequest {
  merged_at?: string | null;
  merge_commit_sha?: string | null;
  base?: { ref?: string; repo?: { full_name?: string } };
}

export async function catalogReleaseRevision(
  eventName: string,
  event: ReleaseEvent,
  dispatchRevision: string,
  mainTip: () => Promise<string>,
  hasSuccessfulCI: (revision: string) => Promise<boolean>,
  pullRequests: (revision: string) => Promise<PullRequest[]>,
): Promise<string | undefined> {
  const run = event.workflow_run;
  let revision: string | undefined;
  if (eventName === "workflow_dispatch") {
    revision = dispatchRevision;
  } else if (
    eventName === "workflow_run" &&
    run?.event === "push" &&
    run.conclusion === "success" &&
    run.head_branch === "main" &&
    run.head_repository?.full_name === repository
  ) {
    revision = run.head_sha;
  } else {
    return;
  }
  if (!revision || !shaPattern.test(revision)) {
    throw new Error("Catalog deployment requires a full commit SHA.");
  }
  if (revision !== (await mainTip())) {
    return;
  }
  if (!(await hasSuccessfulCI(revision))) {
    throw new Error("CI has not passed on this main revision.");
  }
  const merged = (await pullRequests(revision)).some(
    (pr) =>
      Boolean(pr.merged_at) &&
      pr.merge_commit_sha === revision &&
      pr.base?.ref === "main" &&
      pr.base.repo?.full_name === repository,
  );
  if (!merged) {
    throw new Error("This main revision did not land through a merged pull request.");
  }
  return revision;
}

export function uploadedVersion(output: string): string {
  const uploads = output
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as { type?: string; worker_name?: string; version_id?: string })
    .filter((entry) => entry.type === "version-upload");
  const [upload] = uploads;
  if (
    uploads.length !== 1 ||
    upload?.worker_name !== worker ||
    !versionPattern.test(upload.version_id ?? "")
  ) {
    throw new Error("Wrangler did not report exactly one uploaded edo-catalog version.");
  }
  return upload.version_id as string;
}

// Activation is a single request sent right after the final main check, so a newer
// main revision cannot be overtaken by preparation work in between.
export async function activateCatalogVersion(
  target: string,
  version: string,
  mainTip: () => Promise<string>,
  activate: (version: string) => Promise<void>,
): Promise<boolean> {
  if (!shaPattern.test(target) || !versionPattern.test(version)) {
    throw new Error("Activation requires a full commit SHA and a Worker version ID.");
  }
  if ((await mainTip()) !== target) {
    return false;
  }
  await activate(version);
  return true;
}

async function github(path: string): Promise<unknown> {
  const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub release verification failed with HTTP ${response.status}.`);
  }
  return response.json();
}

async function mainTip(): Promise<string> {
  const ref = (await github("git/ref/heads/main")) as { object: { sha: string } };
  return ref.object.sha;
}

async function verify(): Promise<void> {
  const path = process.env.GITHUB_EVENT_PATH;
  const output = process.env.GITHUB_OUTPUT;
  if (!path || !output || !process.env.GH_TOKEN) {
    throw new Error("Catalog deployment verification must run in GitHub Actions.");
  }
  const event: ReleaseEvent = JSON.parse(await readFile(path, "utf8"));
  const revision = await catalogReleaseRevision(
    process.env.GITHUB_EVENT_NAME ?? "",
    event,
    process.env.GITHUB_SHA ?? "",
    mainTip,
    async (sha) => {
      const query = new URLSearchParams({
        branch: "main",
        event: "push",
        head_sha: sha,
        status: "success",
      });
      const runs = (await github(`actions/workflows/ci.yml/runs?${query}`)) as {
        total_count: number;
      };
      return runs.total_count > 0;
    },
    async (sha) => (await github(`commits/${sha}/pulls`)) as PullRequest[],
  );
  if (revision) {
    await appendFile(output, `sha=${revision}\n`);
  } else {
    console.log("No eligible catalog deployment for this event.");
  }
}

async function activate(): Promise<void> {
  const { TARGET, WRANGLER_OUTPUT_FILE_PATH, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } =
    process.env;
  if (!TARGET || !WRANGLER_OUTPUT_FILE_PATH || !CLOUDFLARE_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN) {
    throw new Error("Catalog activation must run in the protected release job.");
  }
  const version = uploadedVersion(await readFile(WRANGLER_OUTPUT_FILE_PATH, "utf8"));
  const activated = await activateCatalogVersion(TARGET, version, mainTip, async (id) => {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${worker}/deployments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          strategy: "percentage",
          versions: [{ version_id: id, percentage: 100 }],
          annotations: { "workers/message": `main ${TARGET}` },
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    const body = (await response.json().catch(() => ({}))) as { success?: boolean };
    if (!response.ok || body.success !== true) {
      throw new Error(`Cloudflare activation failed with HTTP ${response.status}.`);
    }
  });
  console.log(
    activated
      ? `Activated version ${version} for main ${TARGET}.`
      : `A newer main revision is available. Leaving version ${version} inactive.`,
  );
}

if (import.meta.main) {
  await (process.argv[2] === "activate" ? activate() : verify());
}
