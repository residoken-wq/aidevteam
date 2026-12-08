import { describe, expect, it } from "vitest";
import {
  APPROVAL_RECEIPTS_EXPORT_NOTE,
  type ApprovalReceiptExportRow,
  ApprovalReceiptsExportQuerySchema,
  AuditSearchQuerySchema,
  buildApprovalReceiptsCsvExport,
  buildApprovalReceiptsFilename,
  buildApprovalReceiptsJsonExport,
  canonicalizeJsonForExport,
  computeExportRowsSha256,
  escapeLikePrefix,
  formatCsvField,
  resolveTimeRange,
  sanitizeCsvCell,
} from "./audit-explorer";

const sampleRow: ApprovalReceiptExportRow = {
  id: "10000000-0000-4000-8000-000000000001",
  project_slug: "proj-alpha",
  environment: "production",
  decision: "approved",
  target_sha: "a".repeat(40),
  release_manifest_digest: `sha256:${"b".repeat(64)}`,
  pipeline_run_id: "123456789",
  approver_github_user_id: 900000001,
  decided_at: "2026-12-06T07:00:00.000Z",
  recorded_at: "2026-12-06T07:01:00.000Z",
  source_repo_id: 555666,
  source_comment_id: 777888,
  source_comment_url: "https://github.com/test-org/test-repo/pull/42#issuecomment-777888",
};

describe("AuditExplorer & ReceiptsExport contracts (P7-05)", () => {
  it("escapes CSV formula injection prefixes (=, +, -, @, tab, CR) and applies RFC 4180 quoting", () => {
    expect(sanitizeCsvCell("=cmd|'/C calc'!A0")).toBe("'=cmd|'/C calc'!A0");
    expect(sanitizeCsvCell("+1+1")).toBe("'+1+1");
    expect(sanitizeCsvCell("-1-1")).toBe("'-1-1");
    expect(sanitizeCsvCell("@SUM(1,1)")).toBe("'@SUM(1,1)");
    expect(sanitizeCsvCell("\tcmd")).toBe("'\tcmd");
    expect(sanitizeCsvCell("\rcmd")).toBe("'\rcmd");
    expect(sanitizeCsvCell("normal")).toBe("normal");

    expect(formatCsvField("=1,2")).toBe("\"'=1,2\"");
    expect(formatCsvField('a"b')).toBe('"a""b"');
    expect(formatCsvField("line1\nline2")).toBe('"line1\nline2"');

    const csv = buildApprovalReceiptsCsvExport([
      {
        ...sampleRow,
        pipeline_run_id: "=HYPERLINK(\"http://evil\")",
        project_slug: "+proj,a",
      },
    ]);
    const lines = csv.split("\r\n");
    expect(lines[0]).toContain("id,project_slug,environment");
    expect(lines[1]).toContain("\"'=HYPERLINK(\"\"http://evil\"\")\"");
    expect(lines[1]).toContain("\"'+proj,a\"");
  });

  it("produces deterministic sha256 regardless of input object key order", () => {
    const rowOrderA: ApprovalReceiptExportRow = { ...sampleRow };
    const rowOrderB = {
      source_comment_url: sampleRow.source_comment_url,
      target_sha: sampleRow.target_sha,
      approver_github_user_id: sampleRow.approver_github_user_id,
      decided_at: sampleRow.decided_at,
      decision: sampleRow.decision,
      environment: sampleRow.environment,
      id: sampleRow.id,
      pipeline_run_id: sampleRow.pipeline_run_id,
      project_slug: sampleRow.project_slug,
      recorded_at: sampleRow.recorded_at,
      release_manifest_digest: sampleRow.release_manifest_digest,
      source_comment_id: sampleRow.source_comment_id,
      source_repo_id: sampleRow.source_repo_id,
    } as ApprovalReceiptExportRow;

    const canonA = canonicalizeJsonForExport([rowOrderA]);
    const canonB = canonicalizeJsonForExport([rowOrderB]);
    expect(canonA).toBe(canonB);
    expect(canonA).not.toContain(": ");
    expect(computeExportRowsSha256([rowOrderA])).toBe(computeExportRowsSha256([rowOrderB]));

    const exported = buildApprovalReceiptsJsonExport({
      orgSlug: "org-test-a",
      range: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-07T00:00:00.000Z" },
      rows: [rowOrderA],
      generatedAt: new Date("2026-12-07T01:00:00.000Z"),
    });
    expect(exported.export_meta.row_count).toBe(1);
    expect(exported.export_meta.sha256).toBe(computeExportRowsSha256([rowOrderB]));
    expect(exported.export_meta.note).toBe(APPROVAL_RECEIPTS_EXPORT_NOTE);
  });

  it("escapes % and _ and backslash in LIKE prefix", () => {
    expect(escapeLikePrefix("release.%")).toBe("release.\\%");
    expect(escapeLikePrefix("approval.receipts_")).toBe("approval.receipts\\_");
    expect(escapeLikePrefix("a\\b%c_d")).toBe("a\\\\b\\%c\\_d");
  });

  it("validates audit search query and 92-day time range", () => {
    expect(AuditSearchQuerySchema.safeParse({ action: "approval.receipts_" }).success).toBe(true);
    expect(AuditSearchQuerySchema.safeParse({ action: "release.%" }).success).toBe(false);
    expect(AuditSearchQuerySchema.safeParse({ actor: "900000001", limit: "200" }).success).toBe(true);
    expect(AuditSearchQuerySchema.safeParse({ limit: "201" }).success).toBe(false);
    expect(AuditSearchQuerySchema.safeParse({ org_id: "123" }).success).toBe(false);

    expect(resolveTimeRange({ from: "2026-09-01", to: "2026-11-30", maxDays: 92 }).ok).toBe(true);
    expect(resolveTimeRange({ from: "2026-08-01", to: "2026-11-30", maxDays: 92 }).ok).toBe(false);
    expect(resolveTimeRange({ from: "2026-12-05", to: "2026-12-01", maxDays: 92 }).ok).toBe(false);
  });

  it("builds safe export filenames and validates export query", () => {
    expect(
      buildApprovalReceiptsFilename({
        orgSlug: "org-test-a",
        fromLabel: "2026-12-01",
        toLabel: "2026-12-07",
        format: "json",
      }),
    ).toBe("approval-receipts-org-test-a-2026-12-01-2026-12-07.json");

    expect(
      ApprovalReceiptsExportQuerySchema.safeParse({
        format: "csv",
        from: "2026-12-01",
        to: "2026-12-07",
      }).success,
    ).toBe(true);
    expect(
      ApprovalReceiptsExportQuerySchema.safeParse({
        format: "xml",
        from: "2026-12-01",
        to: "2026-12-07",
      }).success,
    ).toBe(false);
  });

  it("FIX-02: rejects null bytes in AuditSearchQuerySchema and ApprovalReceiptsExportQuerySchema string fields", () => {
    expect(AuditSearchQuerySchema.safeParse({ target_type: "support\u0000_ticket" }).success).toBe(false);
    expect(AuditSearchQuerySchema.safeParse({ from: "2026-12-01\u0000" }).success).toBe(false);
    expect(AuditSearchQuerySchema.safeParse({ to: "2026-12-07\u0000" }).success).toBe(false);
    expect(AuditSearchQuerySchema.safeParse({ target_type: "tài_khoản_tiếng_Việt" }).success).toBe(true);

    expect(
      ApprovalReceiptsExportQuerySchema.safeParse({
        format: "json",
        from: "2026-12-01\u0000",
        to: "2026-12-07",
      }).success,
    ).toBe(false);
    expect(
      ApprovalReceiptsExportQuerySchema.safeParse({
        format: "json",
        from: "2026-12-01",
        to: "2026-12-07\u0000",
      }).success,
    ).toBe(false);
  });
});
