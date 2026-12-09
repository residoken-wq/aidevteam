import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import { DEFAULT_SUPPORT_SLA_TARGETS, applyHumanSeverityOverride } from "./support-severity";
import { draftStatusFeedback } from "./support-status-feedback";
import { draftEngineeringTaskFromTicket } from "./support-task-bridge";
import {
  buildSupportSuggestionBundle,
  SUPPORT_JOURNEY_WARNINGS,
  SupportSuggestionBundleInputSchema,
  SupportSuggestionBundleOutputSchema,
  type SupportSuggestionBundleInput,
} from "./support-journey";

const VALID_TICKET_ID = "11111111-1111-4111-8111-111111111111";
const VALID_CANDIDATE_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PRODUCT_CANDIDATE_ID = "33333333-3333-4333-8333-333333333333";
const VALID_TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";

function makeBaseInput(
  overrides: Partial<SupportSuggestionBundleInput> = {},
): SupportSuggestionBundleInput {
  return {
    ticket: {
      id: VALID_TICKET_ID,
      product: "product-alpha",
      kind: "bug",
      status: "open",
      title: "Học viên Test 01 gặp lỗi HTTP 500 khi lưu báo cáo",
      description:
        "Khi Học viên Test 01 bấm nút lưu báo cáo trên product-alpha thì màn hình báo lỗi HTTP 500.",
      has_evidence: true,
      release_version: "1.4.0",
      created_at: "2026-12-09T07:00:00.000Z",
      ...overrides.ticket,
    },
    candidates: overrides.candidates ?? [
      {
        id: VALID_CANDIDATE_ID,
        product: "product-alpha",
        title: "Lỗi HTTP 500 khi lưu báo cáo trên product-alpha",
        description: "Học viên bấm nút lưu báo cáo bị lỗi HTTP 500 trên product-alpha.",
        kind: "bug",
        release_version: "1.4.0",
        status: "triaged",
        created_at: "2026-12-08T10:00:00.000Z",
      },
      {
        id: OTHER_PRODUCT_CANDIDATE_ID,
        product: "product-beta",
        title: "Học viên Test 01 gặp lỗi 500 khi lưu báo cáo",
        description: "Trùng tiêu đề nhưng thuộc product khác.",
        kind: "bug",
        release_version: "1.4.0",
        status: "open",
        created_at: "2026-12-08T09:00:00.000Z",
      },
    ],
    severity_signals: overrides.severity_signals,
    requested_by: overrides.requested_by ?? {
      github_user_id: 900000001,
      role: "maintainer",
    },
    locale: overrides.locale ?? "vi",
  };
}

/**
 * End-to-end 6-step support journey simulation using fake data only (test-only helper, not exported).
 */
function simulateSupportJourney(options: {
  role: "org_admin" | "maintainer" | "viewer";
  verifiedBeforeDeploy?: boolean;
  omitReleaseEvidence?: boolean;
}) {
  // Step 1: End-user bug report (fake data)
  const reportedTicket = {
    id: VALID_TICKET_ID,
    product: "product-alpha",
    kind: "bug" as const,
    status: "open" as const,
    title: "Học viên Test 01 gặp lỗi HTTP 500 khi xuất hóa đơn",
    description:
      "Học viên Test 01 (test01@example.com) không lưu được và gặp lỗi HTTP 500 khi xuất hóa đơn trên product-alpha.",
    has_evidence: true,
    release_version: "1.4.0",
    created_at: "2026-12-09T07:00:00.000Z",
  };

  // Step 2: Read-only suggestion bundle
  const bundle = buildSupportSuggestionBundle({
    ticket: reportedTicket,
    candidates: [
      {
        id: VALID_CANDIDATE_ID,
        product: "product-alpha",
        title: "Lỗi HTTP 500 khi xuất hóa đơn",
        description: "Xuất hóa đơn trên product-alpha bị lỗi HTTP 500.",
        kind: "bug",
        release_version: "1.4.0",
        status: "triaged",
        created_at: "2026-12-08T11:00:00.000Z",
      },
    ],
    severity_signals: {
      production: true,
      workaround_available: false,
      affected_users_estimate: 5,
    },
    requested_by: {
      github_user_id: 900000001,
      role: options.role,
    },
    locale: "vi",
  });

  // Step 3: Human reviews and selects SEV
  const severityDecision = applyHumanSeverityOverride(bundle.severity, {
    github_user_id: 900000001,
    severity: "SEV1",
    reason: "Xác nhận nâng lên SEV1 vì ảnh hưởng xuất hóa đơn trên production.",
  });

  // Step 4: Engineering task draft with human-selected SEV
  const taskDraftResult = draftEngineeringTaskFromTicket({
    ticket: {
      id: reportedTicket.id,
      product: reportedTicket.product,
      kind: reportedTicket.kind,
      title: reportedTicket.title,
      description: reportedTicket.description,
      release_version: reportedTicket.release_version,
    },
    triage_category: bundle.triage.category,
    severity: severityDecision.selected,
    requested_by: {
      github_user_id: 900000001,
      role: options.role,
    },
  });

  // Step 5: Fake deploy + verification evidence
  const deployedAt = "2026-12-09T09:00:00.000Z";
  const verifiedAt = options.verifiedBeforeDeploy
    ? "2026-12-09T08:59:59.000Z"
    : "2026-12-09T09:15:00.000Z";

  const releaseEvidence = options.omitReleaseEvidence
    ? undefined
    : {
        version: "1.4.1",
        target_sha: VALID_TARGET_SHA,
        deployed_at: deployedAt,
      };

  const verificationEvidence = {
    verified_by_github_user_id: 900000002,
    verified_at: verifiedAt,
    method: "uat" as const,
  };

  // Mid-step check: deployed without verification cannot emit "fixed"
  const feedbackBeforeVerify = releaseEvidence
    ? draftStatusFeedback({
        ticket: {
          id: reportedTicket.id,
          status: "triaged",
          kind: reportedTicket.kind,
          locale: "vi",
        },
        evidence: {
          release: releaseEvidence,
        },
      })
    : null;

  // Step 6: Final status feedback draft
  const finalFeedback = draftStatusFeedback({
    ticket: {
      id: reportedTicket.id,
      status: "closed",
      kind: reportedTicket.kind,
      locale: "vi",
    },
    evidence: {
      ...(releaseEvidence ? { release: releaseEvidence } : {}),
      verification: verificationEvidence,
    },
  });

  return {
    reportedTicket,
    bundle,
    severityDecision,
    taskDraftResult,
    feedbackBeforeVerify,
    finalFeedback,
  };
}

describe("support-journey read-only suggestion bundle (P8-11A)", () => {
  describe("exports, purity, and schema strictness", () => {
    it("re-exports support-journey symbols from packages/contracts barrel and has no node:* or side-effect imports", () => {
      expect(typeof barrel.buildSupportSuggestionBundle).toBe("function");
      expect(barrel.SupportSuggestionBundleInputSchema).toBe(SupportSuggestionBundleInputSchema);
      expect(barrel.SupportSuggestionBundleOutputSchema).toBe(SupportSuggestionBundleOutputSchema);
      expect(barrel.SUPPORT_JOURNEY_WARNINGS).toEqual(SUPPORT_JOURNEY_WARNINGS);

      const source = readFileSync(path.join(__dirname, "support-journey.ts"), "utf8");
      expect(source).not.toMatch(/\bfrom\s+["']node:/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/\bchild_process\b/);
    });

    it("enforces .strict() and rejects unknown extra keys at every level", () => {
      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...makeBaseInput(),
          extra_root_key: true,
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...makeBaseInput(),
          ticket: {
            ...makeBaseInput().ticket,
            auto_create_task: true,
          },
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...makeBaseInput(),
          severity_signals: {
            production: true,
            forced_severity: "SEV1",
          },
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...makeBaseInput(),
          requested_by: {
            github_user_id: 900000001,
            role: "maintainer",
            extra: 1,
          },
        }).success,
      ).toBe(false);
    });

    it("rejects null bytes (\\u0000) in ticket and candidate fields", () => {
      const base = makeBaseInput();

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...base,
          ticket: { ...base.ticket, title: "Lỗi\u0000nghiêm trọng" },
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...base,
          ticket: { ...base.ticket, description: "Mô tả\u0000chứa null" },
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...base,
          ticket: { ...base.ticket, release_version: "1.4.\u00000" },
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...base,
          ticket: { ...base.ticket, created_at: "2026-12-09T07:00:00.000Z\u0000" },
        }).success,
      ).toBe(false);

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...base,
          candidates: [
            {
              ...base.candidates![0]!,
              description: "Ứng viên\u0000lỗi",
            },
          ],
        }).success,
      ).toBe(false);
    });

    it("rejects more than 500 candidates", () => {
      const base = makeBaseInput();
      const tooMany = Array.from({ length: 501 }, (_, idx) => ({
        id: `cand-${idx}`,
        product: "product-alpha",
        title: `Ticket ${idx}`,
        description: "Mô tả lỗi",
        kind: "bug" as const,
        status: "open" as const,
        created_at: "2026-12-08T08:00:00.000Z",
      }));

      expect(
        SupportSuggestionBundleInputSchema.safeParse({
          ...base,
          candidates: tooMany,
        }).success,
      ).toBe(false);
    });
  });

  describe("bundle generation across ticket kinds and roles", () => {
    it("builds a complete read-only bundle for a bug ticket with maintainer role", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          severity_signals: {
            production: true,
            workaround_available: false,
          },
        }),
      );

      expect(SupportSuggestionBundleOutputSchema.parse(bundle)).toEqual(bundle);
      expect(bundle.triage.category).toBe("bug");
      expect(bundle.triage.requiresHuman).toBe(true);
      expect(bundle.duplicates.candidates.map((c) => c.id)).toContain(VALID_CANDIDATE_ID);
      expect(bundle.duplicates.candidates.map((c) => c.id)).not.toContain(
        OTHER_PRODUCT_CANDIDATE_ID,
      );
      expect(bundle.duplicates.stats.skipped_other_product).toBe(1);
      expect(bundle.duplicates.requiresHuman).toBe(true);
      expect(bundle.severity.suggested).toBe("SEV2");
      expect(bundle.severity.slaTargets).toEqual(DEFAULT_SUPPORT_SLA_TARGETS.SEV2);
      expect(bundle.severity.requiresHuman).toBe(true);
      expect(bundle.task_draft).not.toBeNull();
      expect(bundle.task_draft_denied_reason).toBeNull();
      expect(bundle.task_draft!.labels).toContain("kind:bug");
      expect(bundle.task_draft!.labels).toContain("severity:sev2");
      expect(bundle.status_feedback.messageKind).toBe("acknowledged");
      expect(bundle.status_feedback.messageKind).not.toBe("fixed");
      expect(bundle.status_feedback.requiresHuman).toBe(true);
      expect(bundle.requiresHuman).toBe(true);
    });

    it("propagates ticket.kind to suggestSeverity so a bug without bug keywords still gets baseline SEV3", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "bug",
            status: "open",
            title: "Biểu đồ lệch trục",
            description: "Cột hiển thị hơi lệch bên phải trên product-alpha.",
            has_evidence: true,
          },
          candidates: [],
        }),
      );

      expect(bundle.severity.suggested).toBe("SEV3");
      expect(bundle.severity.reasons).toContain("baseline_bug");
    });

    it("builds a bundle for a question ticket (faq -> SEV4, task draft allowed for org_admin)", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "question",
            status: "open",
            title: "Làm sao để đổi mật khẩu cho Học viên Test 01?",
            description: "Xin hướng dẫn cách đổi mật khẩu trên product-alpha.",
            has_evidence: false,
          },
          candidates: [],
          requested_by: {
            github_user_id: 900000001,
            role: "org_admin",
          },
          locale: "vi",
        }),
      );

      expect(bundle.triage.category).toBe("faq");
      expect(bundle.severity.suggested).toBe("SEV4");
      expect(bundle.severity.slaTargets).toEqual(DEFAULT_SUPPORT_SLA_TARGETS.SEV4);
      expect(bundle.severity.hotfixEligible).toBe(false);
      expect(bundle.task_draft).not.toBeNull();
      expect(bundle.task_draft_denied_reason).toBeNull();
      expect(bundle.task_draft!.labels).toContain("kind:question");
      expect(bundle.status_feedback.messageKind).toBe("acknowledged");
      expect(bundle.requiresHuman).toBe(true);
    });

    it("builds a bundle for a feature ticket (feature_request -> SEV4, English locale)", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "feature",
            status: "triaged",
            title: "Feature request: export CSV for Test User 01",
            description: "Please add CSV export enhancement for product-alpha reports.",
            has_evidence: false,
          },
          candidates: [],
          locale: "en",
        }),
      );

      expect(bundle.triage.category).toBe("feature_request");
      expect(bundle.severity.suggested).toBe("SEV4");
      expect(bundle.task_draft).not.toBeNull();
      expect(bundle.task_draft!.labels).toContain("kind:feature");
      expect(bundle.task_draft!.labels).toContain("triage:feature_request");
      expect(bundle.status_feedback.messageKind).toBe("in_progress");
      expect(bundle.status_feedback.claims).toContain("request_under_review");
      expect(bundle.requiresHuman).toBe(true);
    });

    it("enforces security invariants when triage detects security (even without security_reported flag): no duplicates, severity >= SEV2, status not fixed", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "question",
            status: "closed",
            title: "Question about bypass auth on login",
            description: "Test User 01 observed a bypass auth issue on product-alpha.",
            has_evidence: false,
          },
          locale: "en",
        }),
      );

      expect(bundle.triage.category).toBe("security");
      expect(bundle.triage.escalate).toBe(true);
      expect(bundle.duplicates.candidates).toEqual([]);
      expect(bundle.duplicates.reasons).toContain("security_never_grouped");
      expect(["SEV1", "SEV2"]).toContain(bundle.severity.suggested);
      expect(bundle.severity.reasons).toContain("triage_category_security");
      expect(bundle.status_feedback.messageKind).not.toBe("fixed");
      expect(bundle.warnings).toContain("security_ticket_never_grouped");
      expect(bundle.warnings).toContain("triage_escalated");
      expect(bundle.requiresHuman).toBe(true);
    });

    it("enforces security invariants when severity_signals.security_reported is true on production unmitigated", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "bug",
            status: "triaged",
            title: "Lỗi hiển thị thông tin lạ",
            description: "Báo cáo nghi ngờ bất thường quyền truy cập.",
            has_evidence: true,
          },
          severity_signals: {
            security_reported: true,
            production: true,
            workaround_available: false,
          },
        }),
      );

      expect(bundle.duplicates.candidates).toEqual([]);
      expect(bundle.duplicates.reasons).toContain("security_never_grouped");
      expect(bundle.severity.suggested).toBe("SEV1");
      expect(bundle.severity.hotfixEligible).toBe(true);
      expect(bundle.status_feedback.messageKind).not.toBe("fixed");
      expect(bundle.requiresHuman).toBe(true);
    });

    it("denies task_draft for viewer role with task_draft: null and task_draft_denied_reason", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "bug",
            status: "open",
            title: "Nút xuất báo cáo không bấm được",
            description: "Học viên Test 01 không bấm được nút xuất báo cáo.",
            has_evidence: true,
          },
          requested_by: {
            github_user_id: 900000003,
            role: "viewer",
          },
        }),
      );

      expect(bundle.task_draft).toBeNull();
      expect(bundle.task_draft_denied_reason).toBe("role_not_allowed");
      expect(bundle.warnings).toContain("task_draft_role_denied");
      expect(bundle.triage.category).toBe("bug");
      expect(bundle.severity.suggested).toBe("SEV3");
      expect(bundle.status_feedback.messageKind).toBe("acknowledged");
      expect(bundle.requiresHuman).toBe(true);
    });

    it("never emits 'fixed' status_feedback in bundle even when bug ticket status is closed", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            ...makeBaseInput().ticket,
            kind: "bug",
            status: "closed",
          },
        }),
      );

      expect(bundle.status_feedback.messageKind).toBe("in_progress");
      expect(bundle.status_feedback.messageKind).not.toBe("fixed");
      expect(bundle.status_feedback.blocked).toEqual([
        "fixed_requires_deploy_evidence",
        "fixed_requires_verification",
      ]);
      expect(bundle.warnings).toContain("status_feedback_blocked");
      expect(bundle.requiresHuman).toBe(true);
    });

    it("neutralizes untrusted markdown/slash/mention/bidi payloads inside task_draft and propagates warnings", () => {
      const bundle = buildSupportSuggestionBundle(
        makeBaseInput({
          ticket: {
            id: VALID_TICKET_ID,
            product: "product-alpha",
            kind: "bug",
            status: "open",
            title: "Lỗi 500 ``` /approve-production",
            description: "Chạy /approve-uat và ping @residoken-wq <!-- hidden --> \u202Efake",
            has_evidence: false,
          },
        }),
      );

      expect(bundle.task_draft).not.toBeNull();
      expect(bundle.task_draft!.title).toBe(`[support:${VALID_TICKET_ID}] bug in product-alpha`);
      expect(bundle.task_draft!.untrusted_excerpt).not.toContain("```");
      expect(bundle.task_draft!.untrusted_excerpt).toContain("[/]approve-production");
      expect(bundle.task_draft!.untrusted_excerpt).toContain("[@]residoken-wq");
      expect(bundle.warnings).toContain("neutralized_fence");
      expect(bundle.warnings).toContain("neutralized_slash_command");
      expect(bundle.warnings).toContain("neutralized_mention");
      expect(bundle.warnings).toContain("neutralized_html_comment");
      expect(bundle.warnings).toContain("stripped_bidi_override");
    });

    it("is strictly deterministic and keeps requiresHuman=true across all nested structures", () => {
      const input = makeBaseInput({
        severity_signals: { production: true, affected_users_estimate: 12 },
      });

      const first = buildSupportSuggestionBundle(input);
      const second = buildSupportSuggestionBundle(input);

      expect(first).toEqual(second);
      expect(first.requiresHuman).toBe(true);
      expect(first.triage.requiresHuman).toBe(true);
      expect(first.duplicates.requiresHuman).toBe(true);
      for (const candidate of first.duplicates.candidates) {
        expect(candidate.requiresHuman).toBe(true);
      }
      expect(first.severity.requiresHuman).toBe(true);
      expect(first.status_feedback.requiresHuman).toBe(true);
    });
  });

  describe("simulateSupportJourney (6-step end-to-end simulation with fake data)", () => {
    it("completes the 6-step bug journey and emits 'fixed' ONLY when both deploy and post-deploy verification are present", () => {
      const journey = simulateSupportJourney({ role: "maintainer" });

      // Step 2: Suggestion bundle
      expect(journey.bundle.triage.category).toBe("bug");
      expect(journey.bundle.duplicates.candidates.map((c) => c.id)).toContain(VALID_CANDIDATE_ID);
      expect(journey.bundle.severity.suggested).toBe("SEV2");
      expect(journey.bundle.task_draft).not.toBeNull();
      expect(journey.bundle.status_feedback.messageKind).toBe("acknowledged");
      expect(journey.bundle.status_feedback.body).not.toContain("test01@example.com");
      expect(journey.bundle.requiresHuman).toBe(true);

      // Step 3: Human severity override
      expect(journey.severityDecision.suggested).toBe("SEV2");
      expect(journey.severityDecision.selected).toBe("SEV1");
      expect(journey.severityDecision.overridden).toBe(true);
      expect(journey.severityDecision.requiresHuman).toBe(true);

      // Step 4: Engineering task draft with human-selected SEV
      expect(journey.taskDraftResult.ok).toBe(true);
      if (journey.taskDraftResult.ok) {
        expect(journey.taskDraftResult.draft.labels).toContain("severity:sev1");
        expect(journey.taskDraftResult.requiresHuman).toBe(true);
      }

      // Step 5: Deployed without verification cannot emit "fixed"
      expect(journey.feedbackBeforeVerify).not.toBeNull();
      expect(journey.feedbackBeforeVerify!.messageKind).toBe("fix_pending_release");
      expect(journey.feedbackBeforeVerify!.blocked).toEqual(["fixed_requires_verification"]);
      expect(journey.feedbackBeforeVerify!.requiresHuman).toBe(true);

      // Step 6: Deployed + post-deploy verified -> "fixed"
      expect(journey.finalFeedback.messageKind).toBe("fixed");
      expect(journey.finalFeedback.claims).toEqual([
        "fixed_in_release",
        "verified_after_deploy",
        "ticket_closed",
      ]);
      expect(journey.finalFeedback.blocked).toEqual([]);
      expect(journey.finalFeedback.requiresHuman).toBe(true);
    });

    it("blocks 'fixed' when verification happens before deploy", () => {
      const journey = simulateSupportJourney({
        role: "org_admin",
        verifiedBeforeDeploy: true,
      });

      expect(journey.finalFeedback.messageKind).toBe("fix_pending_release");
      expect(journey.finalFeedback.messageKind).not.toBe("fixed");
      expect(journey.finalFeedback.claims).toEqual(["fix_pending_release"]);
      expect(journey.finalFeedback.blocked).toEqual(["verification_before_deploy"]);
      expect(journey.finalFeedback.requiresHuman).toBe(true);
    });

    it("blocks 'fixed' when release deploy evidence is missing", () => {
      const journey = simulateSupportJourney({
        role: "org_admin",
        omitReleaseEvidence: true,
      });

      expect(journey.finalFeedback.messageKind).toBe("fix_pending_release");
      expect(journey.finalFeedback.blocked).toEqual(["fixed_requires_deploy_evidence"]);
      expect(journey.finalFeedback.requiresHuman).toBe(true);
    });

    it("denies task draft for viewer role across the simulated journey", () => {
      const journey = simulateSupportJourney({ role: "viewer" });

      expect(journey.bundle.task_draft).toBeNull();
      expect(journey.bundle.task_draft_denied_reason).toBe("role_not_allowed");
      expect(journey.taskDraftResult).toEqual({
        ok: false,
        reason: "role_not_allowed",
      });
      expect(journey.bundle.requiresHuman).toBe(true);
    });
  });
});
