import { appendFile, readFile } from "node:fs/promises";

const repository = "lightwork-studio/edo";

interface ReleaseEvent {
  workflow_run?: {
    event?: string;
    conclusion?: string;
    head_branch?: string;
    head_sha?: string;
    head_repository?: { full_name?: string };
  };
}

export async function catalogReleaseRevision(
  eventName: string,
  event: ReleaseEvent,
  dispatchRevision: string,
  mainTip: () => Promise<string>,
  hasSuccessfulCI: (revision: string) => Promise<boolean>,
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
  if (!revision || !/^[0-9a-f]{40}$/.test(revision)) {
    throw new Error("Catalog deployment requires a full commit SHA.");
  }
  if (revision !== (await mainTip())) {
    return;
  }
  if (!(await hasSuccessfulCI(revision))) {
    throw new Error("CI has not passed on this main revision.");
  }
  return revision;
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

if (import.meta.main) {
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
    async () => {
      const ref = (await github("git/ref/heads/main")) as { object: { sha: string } };
      return ref.object.sha;
    },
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
  );
  if (revision) {
    await appendFile(output, `sha=${revision}\n`);
  } else {
    console.log("No eligible catalog deployment for this event.");
  }
}
