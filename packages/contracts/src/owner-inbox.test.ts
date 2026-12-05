import { describe, expect, it } from "vitest";
import { OwnerInboxResponseSchema } from "./owner-inbox";

describe("OwnerInboxResponseSchema (OPS-05)", () => {
  it("validates a complete owner inbox payload", () => {
    const sample = {
      totalCount: 4,
      releases: {
        count: 1,
        items: [
          {
            id: "a0000000-0000-4000-8000-000000000001",
            digest: `sha256:${"a".repeat(64)}`,
            releaseVersion: "0.3.0",
            kind: "release_train",
            targetSha: "0123456789abcdef0123456789abcdef01234567",
            projectSlug: "demo-app",
            createdAt: "2026-12-05T00:00:00.000Z",
            invalid: false,
            images: [{ name: "api", ref: `ghcr.io/org/api@sha256:${"a".repeat(64)}` }],
            pipelineRuns: [{ workflow: "ci", runId: "1001", url: null }],
            migrations: ["0032_release_approval_receipts"],
            pullRequests: [10],
            rollbackPlan: "Rollback to previous digest",
            approvals: [],
            status: "waiting_uat",
            approveLink: {
              url: null,
              command: `/approve-uat sha256:${"a".repeat(64)}`,
            },
          },
        ],
      },
      pullRequests: {
        count: 1,
        items: [
          {
            repoId: 900001,
            repoFullName: "example-org/repo",
            projectSlug: "demo-app",
            number: 12,
            title: "Test PR",
            url: "https://github.com/example-org/repo/pull/12",
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
        ],
      },
      taskContracts: {
        count: 1,
        items: [
          {
            id: "a0000000-0000-4000-8000-000000000002",
            projectSlug: "demo-app",
            projectName: "Demo App",
            number: 5,
            title: "Task 5",
            status: "TODO",
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
        ],
      },
      escalations: {
        count: 1,
        items: [
          {
            id: "a0000000-0000-4000-8000-000000000003",
            taskId: "a0000000-0000-4000-8000-000000000004",
            projectSlug: "demo-app",
            projectName: "Demo App",
            taskNumber: 6,
            taskTitle: "Task 6",
            repoId: 900001,
            repoFullName: "example-org/repo",
            prNumber: 15,
            prUrl: "https://github.com/example-org/repo/pull/15",
            reason: "max_attempts",
            escalatedAt: "2026-12-05T00:00:00.000Z",
          },
        ],
      },
    };
    expect(OwnerInboxResponseSchema.safeParse(sample).success).toBe(true);
  });

  it("rejects PR titles longer than 200 characters", () => {
    const sample = {
      totalCount: 1,
      releases: { count: 0, items: [] },
      pullRequests: {
        count: 1,
        items: [
          {
            repoId: 900001,
            repoFullName: "example-org/repo",
            projectSlug: "demo-app",
            number: 12,
            title: "x".repeat(201),
            url: null,
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
        ],
      },
      taskContracts: { count: 0, items: [] },
      escalations: { count: 0, items: [] },
    };
    expect(OwnerInboxResponseSchema.safeParse(sample).success).toBe(false);
  });
});
