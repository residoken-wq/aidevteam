import { describe, expect, it } from "vitest";
import {
  GITHUB_WEBHOOK_EVENT_ALLOWLIST,
  GithubWebhookDeliveryIdSchema,
  GithubWebhookEventSchema,
  GithubWebhookHeadersSchema,
  GithubWebhookSignatureSchema,
  isAllowedGithubWebhookEvent,
} from "./github-webhook";

describe("GitHub webhook contracts (P5-02)", () => {
  it("recognizes all allowlisted events and rejects unknown events", () => {
    const expected = [
      "ping",
      "installation",
      "installation_repositories",
      "repository",
      "issues",
      "issue_comment",
      "pull_request",
      "pull_request_review",
      "check_run",
      "check_suite",
      "status",
      "workflow_run",
      "push",
    ];
    expect([...GITHUB_WEBHOOK_EVENT_ALLOWLIST]).toEqual(expected);
    for (const ev of expected) {
      expect(isAllowedGithubWebhookEvent(ev)).toBe(true);
    }
    expect(isAllowedGithubWebhookEvent("star")).toBe(false);
    expect(isAllowedGithubWebhookEvent("fork")).toBe(false);
    expect(isAllowedGithubWebhookEvent("PING")).toBe(false);
  });

  it("validates X-GitHub-Event header format ^[a-z_]{1,64}$", () => {
    expect(GithubWebhookEventSchema.safeParse("ping").success).toBe(true);
    expect(GithubWebhookEventSchema.safeParse("pull_request_review").success).toBe(true);
    expect(GithubWebhookEventSchema.safeParse("a".repeat(64)).success).toBe(true);

    expect(GithubWebhookEventSchema.safeParse("").success).toBe(false);
    expect(GithubWebhookEventSchema.safeParse("a".repeat(65)).success).toBe(false);
    expect(GithubWebhookEventSchema.safeParse("PullRequest").success).toBe(false);
    expect(GithubWebhookEventSchema.safeParse("pull-request").success).toBe(false);
    expect(GithubWebhookEventSchema.safeParse("pull_request1").success).toBe(false);
  });

  it("validates X-GitHub-Delivery GUID format", () => {
    expect(GithubWebhookDeliveryIdSchema.safeParse("72d3162e-cc78-11e3-81ab-4c9367dc0958").success).toBe(true);
    expect(GithubWebhookDeliveryIdSchema.safeParse("11111111-1111-1111-1111-111111111111").success).toBe(true);
    expect(GithubWebhookDeliveryIdSchema.safeParse("72D3162E-CC78-11E3-81AB-4C9367DC0958").success).toBe(true);

    expect(GithubWebhookDeliveryIdSchema.safeParse("").success).toBe(false);
    expect(GithubWebhookDeliveryIdSchema.safeParse("not-a-guid").success).toBe(false);
    expect(GithubWebhookDeliveryIdSchema.safeParse("72d3162ecc7811e381ab4c9367dc0958").success).toBe(false);
  });

  it("validates X-Hub-Signature-256 header format", () => {
    expect(GithubWebhookSignatureSchema.safeParse(`sha256=${"a".repeat(64)}`).success).toBe(true);
    expect(GithubWebhookSignatureSchema.safeParse(`sha256=${"0123456789abcdef".repeat(4)}`).success).toBe(true);

    expect(GithubWebhookSignatureSchema.safeParse("").success).toBe(false);
    expect(GithubWebhookSignatureSchema.safeParse("a".repeat(64)).success).toBe(false);
    expect(GithubWebhookSignatureSchema.safeParse(`sha256=${"A".repeat(64)}`).success).toBe(false);
    expect(GithubWebhookSignatureSchema.safeParse(`sha256=${"a".repeat(63)}`).success).toBe(false);
    expect(GithubWebhookSignatureSchema.safeParse(`sha256=${"a".repeat(65)}`).success).toBe(false);
  });

  it("validates combined required headers", () => {
    const valid = GithubWebhookHeadersSchema.safeParse({
      signature256: `sha256=${"0".repeat(64)}`,
      event: "push",
      deliveryId: "72d3162e-cc78-11e3-81ab-4c9367dc0958",
    });
    expect(valid.success).toBe(true);
  });
});
