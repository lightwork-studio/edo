import { describe, expect, it, vi } from "vitest";
import {
  activateCatalogVersion,
  catalogReleaseRevision,
  uploadedVersion,
} from "./deploy-revision.ts";

const head = "a".repeat(40);
const newer = "b".repeat(40);
const version = "0f6d4c2e-8a1b-4c3d-9e5f-1a2b3c4d5e6f";
const workflow_run = {
  event: "push",
  conclusion: "success",
  head_branch: "main",
  head_sha: head,
  head_repository: { full_name: "lightwork-studio/edo" },
};
const mergedPullRequest = {
  merged_at: "2026-11-28T20:00:00Z",
  merge_commit_sha: head,
  base: { ref: "main", repo: { full_name: "lightwork-studio/edo" } },
};
const merged = async () => [mergedPullRequest];

describe("catalog release revision", () => {
  it("uses the CI commit rather than the triggering workflow's checkout", async () => {
    const check = vi.fn(async () => true);
    await expect(
      catalogReleaseRevision(
        "workflow_run",
        { workflow_run },
        newer,
        async () => head,
        check,
        merged,
      ),
    ).resolves.toBe(head);
    expect(check).toHaveBeenCalledExactlyOnceWith(head);
  });

  it.each([
    { event: "pull_request" },
    { head_repository: { full_name: "contributor/edo" } },
    { head_branch: "branch" },
    { conclusion: "failure" },
  ])("ignores an ineligible CI run %j", async (change) => {
    const tip = vi.fn(async () => head);
    await expect(
      catalogReleaseRevision(
        "workflow_run",
        { workflow_run: { ...workflow_run, ...change } },
        head,
        tip,
        async () => true,
        merged,
      ),
    ).resolves.toBeUndefined();
    expect(tip).not.toHaveBeenCalled();
  });

  it("skips a successful run for a superseded revision", async () => {
    const check = vi.fn(async () => true);
    await expect(
      catalogReleaseRevision(
        "workflow_run",
        { workflow_run },
        newer,
        async () => newer,
        check,
        merged,
      ),
    ).resolves.toBeUndefined();
    expect(check).not.toHaveBeenCalled();
  });

  it("requires successful CI on the exact manually selected main commit", async () => {
    await expect(
      catalogReleaseRevision(
        "workflow_dispatch",
        {},
        head,
        async () => head,
        async () => false,
        merged,
      ),
    ).rejects.toThrow("CI has not passed");
  });

  it.each([
    ["a direct push", []],
    ["an open pull request", [{ ...mergedPullRequest, merged_at: null }]],
    ["a pull request merged elsewhere", [{ ...mergedPullRequest, merge_commit_sha: newer }]],
    [
      "a pull request into another branch",
      [
        {
          ...mergedPullRequest,
          base: { ref: "next", repo: { full_name: "lightwork-studio/edo" } },
        },
      ],
    ],
  ])("rejects a main commit from %s", async (_, pullRequests) => {
    await expect(
      catalogReleaseRevision(
        "workflow_run",
        { workflow_run },
        head,
        async () => head,
        async () => true,
        async () => pullRequests,
      ),
    ).rejects.toThrow("merged pull request");
  });
});

describe("catalog version activation", () => {
  it("activates the uploaded version while its commit is still main", async () => {
    const activate = vi.fn(async () => {});
    await expect(activateCatalogVersion(head, version, async () => head, activate)).resolves.toBe(
      true,
    );
    expect(activate).toHaveBeenCalledExactlyOnceWith(version);
  });

  it("sends no activation when main advanced during upload", async () => {
    const activate = vi.fn(async () => {});
    await expect(activateCatalogVersion(head, version, async () => newer, activate)).resolves.toBe(
      false,
    );
    expect(activate).not.toHaveBeenCalled();
  });

  it("reads the uploaded version from Wrangler's output file", () => {
    const output = [
      JSON.stringify({ type: "wrangler-session", version: 1 }),
      JSON.stringify({ type: "version-upload", worker_name: "edo-catalog", version_id: version }),
      "",
    ].join("\n");
    expect(uploadedVersion(output)).toBe(version);
  });

  it.each([
    ["no upload", JSON.stringify({ type: "wrangler-session" })],
    [
      "another Worker",
      JSON.stringify({
        type: "version-upload",
        worker_name: "edo-catalog-staging",
        version_id: version,
      }),
    ],
    [
      "two uploads",
      [1, 2]
        .map(() =>
          JSON.stringify({
            type: "version-upload",
            worker_name: "edo-catalog",
            version_id: version,
          }),
        )
        .join("\n"),
    ],
  ])("refuses output with %s", (_, output) => {
    expect(() => uploadedVersion(output)).toThrow("exactly one uploaded edo-catalog version");
  });
});
