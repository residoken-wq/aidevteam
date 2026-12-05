import { describe, expect, it } from "vitest";
import {
  decideApprovalReceipt,
  parseApprovalCommand,
  selectApprovalPipelineRunId,
  type ApprovalCommentInput,
  type ApprovalLinkedProjectInput,
  type ApprovalManifestInput,
} from "./release-approval";

const VALID_DIGEST = `sha256:${"a".repeat(64)}`;
const OTHER_DIGEST = `sha256:${"b".repeat(64)}`;
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OWNER_ID = 900000001;
const OTHER_USER_ID = 900000002;

const baseComment = (overrides: Partial<ApprovalCommentInput> = {}): ApprovalCommentInput => ({
  id: 7433253427,
  user: { id: OWNER_ID, type: "User" },
  created_at: "2026-12-05T06:18:27Z",
  updated_at: "2026-12-05T06:18:27Z",
  body: `/approve-uat ${VALID_DIGEST}\n`,
  html_url: "https://github.com/example-org/example-repo/pull/105#issuecomment-7433253427",
  ...overrides,
});

const baseLinkedProject: ApprovalLinkedProjectInput = {
  org_id: "11111111-1111-4111-8111-111111111111",
  project_id: "22222222-2222-4222-8222-222222222222",
  repo_id: 9000000901,
};

const baseManifest: ApprovalManifestInput = {
  id: "33333333-3333-4333-8333-333333333333",
  target_sha: TARGET_SHA,
  digest: VALID_DIGEST,
  pipeline_runs: [
    { workflow: "build-image", run_id: "1002" },
    { workflow: "ci", run_id: "47461651176" },
  ],
};

describe("parseApprovalCommand", () => {
  it("accepts /approve-uat and /approve-production with optional trailing whitespace/newlines", () => {
    expect(parseApprovalCommand(`/approve-uat ${VALID_DIGEST}`)).toEqual({
      environment: "uat",
      digest: VALID_DIGEST,
    });
    expect(parseApprovalCommand(`/approve-production ${VALID_DIGEST}\n`)).toEqual({
      environment: "production",
      digest: VALID_DIGEST,
    });
    expect(parseApprovalCommand(`/approve-production ${VALID_DIGEST}  \r\n\t\n`)).toEqual({
      environment: "production",
      digest: VALID_DIGEST,
    });
  });

  it("rejects leading whitespace, uppercase, malformed digests, extra lines, quotes, and other environments", () => {
    expect(parseApprovalCommand(`/Approve-production ${VALID_DIGEST}`)).toBeNull();
    expect(parseApprovalCommand(` /approve-uat ${VALID_DIGEST}`)).toBeNull();
    expect(parseApprovalCommand(`\n/approve-uat ${VALID_DIGEST}`)).toBeNull();
    expect(parseApprovalCommand(`/approve-uat sha256:${"a".repeat(63)}`)).toBeNull();
    expect(parseApprovalCommand(`/approve-uat sha256:${"A".repeat(64)}`)).toBeNull();
    expect(parseApprovalCommand(`/approve-uat ${VALID_DIGEST}\nsecond line`)).toBeNull();
    expect(parseApprovalCommand(`> /approve-uat ${VALID_DIGEST}`)).toBeNull();
    expect(parseApprovalCommand(`/approve-staging ${VALID_DIGEST}`)).toBeNull();
    expect(parseApprovalCommand(`/approve-uat  ${VALID_DIGEST}`)).toBeNull();
    expect(parseApprovalCommand("")).toBeNull();
  });
});

describe("selectApprovalPipelineRunId", () => {
  it("prefers workflow === 'ci' and otherwise picks the first canonically sorted run", () => {
    expect(
      selectApprovalPipelineRunId([
        { workflow: "build-image", run_id: "200" },
        { workflow: "ci", run_id: "999" },
      ]),
    ).toBe("999");

    expect(
      selectApprovalPipelineRunId([
        { workflow: "zeta", run_id: "1" },
        { workflow: "alpha", run_id: "20" },
        { workflow: "alpha", run_id: "10" },
      ]),
    ).toBe("10");
  });
});

describe("decideApprovalReceipt", () => {
  it("returns receipt when all checks pass and uses ci pipeline_run_id", () => {
    const res = decideApprovalReceipt({
      comment: baseComment({ body: `/approve-production ${VALID_DIGEST}\n` }),
      allowedApproverIds: [OWNER_ID],
      linkedProject: baseLinkedProject,
      manifest: baseManifest,
    });

    expect(res).toEqual({
      ok: true,
      receipt: {
        environment: "production",
        decision: "approved",
        target_sha: TARGET_SHA,
        release_manifest_digest: VALID_DIGEST,
        pipeline_run_id: "47461651176",
        approver_github_user_id: OWNER_ID,
        source_comment_id: 7433253427,
        source_comment_url: "https://github.com/example-org/example-repo/pull/105#issuecomment-7433253427",
        source_repo_id: baseLinkedProject.repo_id,
        project_id: baseLinkedProject.project_id,
        org_id: baseLinkedProject.org_id,
        manifest_id: baseManifest.id,
        decided_at: "2026-12-05T06:18:27Z",
      },
    });
  });

  it("rejects non-command comments with not_a_command", () => {
    const res = decideApprovalReceipt({
      comment: baseComment({ body: "LGTM!" }),
      allowedApproverIds: [OWNER_ID],
      linkedProject: baseLinkedProject,
      manifest: baseManifest,
    });
    expect(res).toEqual({ ok: false, reason: "not_a_command" });
  });

  it("fails closed with allowlist_empty when allowlist is empty even for Owner", () => {
    const res = decideApprovalReceipt({
      comment: baseComment(),
      allowedApproverIds: [],
      linkedProject: baseLinkedProject,
      manifest: baseManifest,
    });
    expect(res).toEqual({ ok: false, reason: "allowlist_empty" });
  });

  it("rejects Bot, App, and missing user with author_not_user", () => {
    for (const user of [
      { id: OWNER_ID, type: "Bot" },
      { id: OWNER_ID, type: "Organization" },
      null,
    ]) {
      const res = decideApprovalReceipt({
        comment: baseComment({ user }),
        allowedApproverIds: [OWNER_ID],
        linkedProject: baseLinkedProject,
        manifest: baseManifest,
      });
      expect(res).toEqual({ ok: false, reason: "author_not_user" });
    }
  });

  it("rejects non-allowlisted user with approver_not_allowed", () => {
    const res = decideApprovalReceipt({
      comment: baseComment({ user: { id: OTHER_USER_ID, type: "User" } }),
      allowedApproverIds: [OWNER_ID],
      linkedProject: baseLinkedProject,
      manifest: baseManifest,
    });
    expect(res).toEqual({ ok: false, reason: "approver_not_allowed" });
  });

  it("rejects edited comments (updated_at !== created_at) with comment_edited", () => {
    const res = decideApprovalReceipt({
      comment: baseComment({ updated_at: "2026-12-05T06:18:28Z" }),
      allowedApproverIds: [OWNER_ID],
      linkedProject: baseLinkedProject,
      manifest: baseManifest,
    });
    expect(res).toEqual({ ok: false, reason: "comment_edited" });
  });

  it("rejects unlinked repository with repo_not_linked", () => {
    const res = decideApprovalReceipt({
      comment: baseComment(),
      allowedApproverIds: [OWNER_ID],
      linkedProject: null,
      manifest: baseManifest,
    });
    expect(res).toEqual({ ok: false, reason: "repo_not_linked" });
  });

  it("rejects missing or mismatched manifest with manifest_not_found", () => {
    expect(
      decideApprovalReceipt({
        comment: baseComment(),
        allowedApproverIds: [OWNER_ID],
        linkedProject: baseLinkedProject,
        manifest: null,
      }),
    ).toEqual({ ok: false, reason: "manifest_not_found" });

    expect(
      decideApprovalReceipt({
        comment: baseComment(),
        allowedApproverIds: [OWNER_ID],
        linkedProject: baseLinkedProject,
        manifest: { ...baseManifest, digest: OTHER_DIGEST },
      }),
    ).toEqual({ ok: false, reason: "manifest_not_found" });
  });
});
