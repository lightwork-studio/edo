import { describe, expect, it, vi } from "vitest";
import { catalogReleaseRevision } from "./deploy-revision.ts";

const head = "a".repeat(40);
const newer = "b".repeat(40);
const workflow_run = {
  event: "push",
  conclusion: "success",
  head_branch: "main",
  head_sha: head,
  head_repository: { full_name: "lightwork-studio/edo" },
};

describe("catalog release revision", () => {
  it("uses the CI commit rather than the triggering workflow's checkout", async () => {
    const check = vi.fn(async () => true);
    await expect(
      catalogReleaseRevision("workflow_run", { workflow_run }, newer, async () => head, check),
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
      ),
    ).resolves.toBeUndefined();
    expect(tip).not.toHaveBeenCalled();
  });

  it("skips a successful run for a superseded revision", async () => {
    const check = vi.fn(async () => true);
    await expect(
      catalogReleaseRevision("workflow_run", { workflow_run }, newer, async () => newer, check),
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
      ),
    ).rejects.toThrow("CI has not passed");
  });
});
