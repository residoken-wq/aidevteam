import { describe, expect, it } from "vitest";
import { apiErrorMessage } from "./api-errors";

describe("apiErrorMessage", () => {
  it("maps SEC-2 passkey gates and SEC-3 secret store errors", () => {
    expect(apiErrorMessage(403, { message: "fresh_login_required" })).toMatch(/đăng nhập lại/);
    expect(apiErrorMessage(403, { message: "step_up_required" })).toMatch(/xác thực lại bằng passkey/);
    expect(apiErrorMessage(503, { message: "secret_store_unavailable" })).toBe(
      "Máy chủ chưa cấu hình khoá mã hoá (KEK); liên hệ Platform Operator.",
    );
    expect(apiErrorMessage(422, { message: "provider_mismatch" })).toMatch(/Anthropic.*Google/);
    expect(apiErrorMessage(422, { message: "usage_mode_assisted" })).toMatch(/Hỗ trợ/);
    expect(apiErrorMessage(422, { message: "usage_mode_assisted" })).toMatch(/org_admin hoặc Platform Operator/);
    expect(apiErrorMessage(422, { message: "account_archived" })).toMatch(/đã lưu trữ/);
    expect(apiErrorMessage(422, { message: "license_not_approved" })).toMatch(/Đã duyệt/);
  });

  it("lists validation issues by field", () => {
    expect(apiErrorMessage(422, { issues: [{ path: "slug", message: "bad" }, { path: "name", message: "required" }] })).toBe("slug: bad; name: required");
  });

  it("maps known conflicts and hides unknown ones", () => {
    expect(apiErrorMessage(409, { message: "project_slug_or_name_taken" })).toMatch(/đã tồn tại/);
    expect(apiErrorMessage(409, { message: "worker_busy" })).toMatch(/Worker đang bận/);
    expect(apiErrorMessage(429, { message: "queue_full" })).toMatch(/Hàng đợi đã đầy/);
    expect(apiErrorMessage(409, { message: "worker_not_dispatchable" })).toMatch(/Worker không khả dụng.*loại không hỗ trợ/);
    expect(apiErrorMessage(409, { message: "remote_worker_disabled" })).toMatch(/Worker agent code thật chưa được bật/);
    expect(apiErrorMessage(409, { message: "task_not_dispatchable" })).toMatch(/Chỉ có thể chạy task/);
    expect(apiErrorMessage(409, { message: "run_not_cancellable" })).toMatch(/Chỉ có thể hủy lượt chạy/);
    expect(apiErrorMessage(409, { message: "task_run_active" })).toMatch(/đang có một lượt chạy/);
    expect(apiErrorMessage(429, {})).toMatch(/Hàng đợi đã đầy/);
    expect(apiErrorMessage(409, { message: "__proto__" })).toMatch(/Có lỗi/);
    expect(apiErrorMessage(409, { message: "kb_document_superseded" })).toMatch(/phiên bản.*mới hơn/);
    expect(apiErrorMessage(422, { message: "kb_content_contains_sensitive_data" })).toMatch(/dữ liệu nhạy cảm/);
    expect(apiErrorMessage(422, { message: "contract_not_approved" })).toBe(
      "Hợp đồng chưa được duyệt, không thể giao việc cho agent coding.",
    );
    expect(apiErrorMessage(409, { message: "newer_deployment_required" })).toMatch(/mở lại.*bản deploy mới hơn/);
  });

  it("maps docs-draft errors (flag_disabled, model_pricing_missing, budget, transitions)", () => {
    expect(apiErrorMessage(403, { message: "docs_draft_disabled", reason: "flag_disabled" })).toMatch(
      /DOCS_DRAFT_ENABLED=false/,
    );
    expect(apiErrorMessage(403, { message: "support_answer_disabled", reason: "flag_disabled" })).toMatch(
      /SUPPORT_ANSWER_ENABLED=false/,
    );
    expect(apiErrorMessage(409, { message: "kb_source_changed" })).toMatch(/lưu trữ hoặc thay đổi/);
    expect(apiErrorMessage(503, { message: "model_pricing_missing", reason: "model_pricing_missing" })).toMatch(
      /đơn giá/,
    );
    expect(apiErrorMessage(422, { message: "org_budget_not_configured" })).toMatch(/chưa được cấu hình ngân sách/);
    expect(apiErrorMessage(429, { message: "org_budget_exceeded" })).toMatch(/vượt hạn mức/);
    expect(apiErrorMessage(429, { message: "purpose_budget_exceeded" })).toMatch(/vượt hạn mức/);
    expect(apiErrorMessage(409, { message: "docs_draft_not_reviewed" })).toMatch(/REVIEWED/);
    expect(apiErrorMessage(409, { message: "docs_draft_already_reviewed" })).toMatch(/đã rà soát/);
  });

  it("maps docs-draft review and publish refusals (P9-05C)", () => {
    expect(apiErrorMessage(403, { message: "docs_draft_self_review" })).toMatch(/tác giả.*tự rà soát/);
    expect(apiErrorMessage(403, { message: "docs_draft_self_publish" })).toMatch(/tác giả.*tự xuất bản/);
    expect(apiErrorMessage(409, { message: "docs_draft_digest_mismatch" })).toMatch(/tải lại trang/);
    expect(apiErrorMessage(409, { message: "docs_draft_manifest_missing" })).toMatch(/release manifest/);
    expect(apiErrorMessage(409, { message: "docs_draft_review_stale" })).toMatch(/rà soát lại/);
    expect(
      apiErrorMessage(409, { message: "docs_publish_blocked", blocked: ["version_not_deployed"] }),
    ).toMatch(/chưa có bằng chứng.*triển khai/);
    expect(
      apiErrorMessage(409, { message: "docs_publish_blocked", blocked: ["reviewer_not_eligible"] }),
    ).toMatch(/chưa đủ điều kiện/);
  });

  it("maps docs-draft release manifest binding errors", () => {
    expect(apiErrorMessage(422, { message: "release_manifest_required" })).toMatch(/Chưa có release manifest/);
    expect(apiErrorMessage(422, { message: "release_manifest_mismatch" })).toMatch(/không khớp.*release manifest/);
    expect(apiErrorMessage(422, { message: "release_manifest_no_pull_requests" })).toMatch(
      /không có danh sách pull request/,
    );
  });

  it("has fixed messages for auth errors and garbage bodies", () => {
    expect(apiErrorMessage(403, null)).toMatch(/không có quyền/);
    expect(apiErrorMessage(404, null)).toBe("Không tìm thấy.");
    expect(apiErrorMessage(500, "<script>")).toBe("Có lỗi xảy ra. Vui lòng thử lại.");
  });
});

describe("assisted run errors", () => {
  it("maps invalid_pr_url with expected URL format", () => {
    expect(
      apiErrorMessage(422, { statusCode: 422, message: "invalid_pr_url", reason: "malformed_pr_url" }),
    ).toMatch(/https:\/\/github\.com\/<owner>\/<repo>\/pull\//);
  });

  it("maps project_repo_not_linked with next step to link repo", () => {
    expect(
      apiErrorMessage(422, { statusCode: 422, message: "project_repo_not_linked", reason: "project_repo_not_linked" }),
    ).toMatch(/liên kết repository.*GitHub/i);
  });

  it("maps pr_repo_mismatch with next step to check PR or repo link", () => {
    expect(
      apiErrorMessage(422, { statusCode: 422, message: "pr_repo_mismatch", reason: "repo_mismatch" }),
    ).toMatch(/không thuộc repository đã liên kết/i);
  });

  it("maps run_not_assisted with next step to create assisted run", () => {
    expect(
      apiErrorMessage(409, { statusCode: 409, message: "run_not_assisted" }),
    ).toMatch(/không ở chế độ assisted/i);
  });

  it("maps run_not_linkable with next step to reload or create new run", () => {
    expect(
      apiErrorMessage(409, { statusCode: 409, message: "run_not_linkable" }),
    ).toMatch(/RUNNING/);
  });

  it("maps project_not_found with next step", () => {
    expect(
      apiErrorMessage(404, { statusCode: 404, message: "project_not_found" }),
    ).toMatch(/Không tìm thấy dự án/);
  });

  it("maps task_not_found with next step", () => {
    expect(
      apiErrorMessage(404, { statusCode: 404, message: "task_not_found" }),
    ).toMatch(/Không tìm thấy task/);
  });

  it("maps run_not_found with next step", () => {
    expect(
      apiErrorMessage(404, { statusCode: 404, message: "run_not_found" }),
    ).toMatch(/Không tìm thấy lượt chạy/);
  });
});

describe("secret-like input", () => {
  it("explains what to do instead of echoing anything", () => {
    const msg = apiErrorMessage(422, { issues: [{ path: "secretRef", message: "This looks like a secret value…", problem: "secret_like" }] });
    expect(msg).toMatch(/không dán secret/i);
  });
});
