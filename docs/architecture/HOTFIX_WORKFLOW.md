# Hotfix Workflow (P6-04 — SEV1/SEV2)

> **Phạm vi:** Ghi nhận và chặn sai thứ tự quy trình hotfix khẩn cấp trong `packages/contracts/src/hotfix.ts`, migration `0034_hotfixes`, và CLI `admin release hotfix …`. Không tự deploy, không tạo approval, không gọi GitHub API.

## 1. Máy trạng thái và chuyển tiếp

Thứ tự bắt buộc theo `docs/operations/RELEASE_POLICY.md` §7 (`SECURITY/QA_REVIEW` chuẩn hoá thành `SECURITY_QA_REVIEW`):

1. `INCIDENT_CONFIRMED`: `emergency_hotfix.enabled === true`, `incident_id` khớp `^INC-\d{8}-\d{3}$`, `severity` nằm trong `policy.emergency_hotfix.applicable_severities` (không hard-code), `severity_justification` dài 20–2000 ký tự.
2. `HOTFIX_BRANCH`: `branch_name` khớp `hotfix/<incident_id>-<slug>` với slug `^[a-z0-9][a-z0-9-]{0,40}$` và đúng `incident_id`.
3. `TARGETED_TESTS`: `ci_run_id` là chuỗi số dương (và `ci_conclusion === "success"` nếu có).
4. `SECURITY_QA_REVIEW`: `reviewer_github_user_id` là số nguyên dương.
5. `AWAITING_SEPARATE_OWNER_APPROVAL`: đã gắn manifest `kind = emergency_hotfix` trùng `incident_id`, đúng `policy_version`, có `rollback_plan` (manifest `release_train` bị từ chối với `manifest_kind_not_hotfix`).
6. `PRODUCTION_DEPLOY`: đánh giá `evaluateReleaseGates(policy, "emergency_hotfix", …)` và `evaluateApprovalEligibility(..., environment: "production", …)` bằng biên nhận khớp **đúng digest manifest hotfix** (`approval_reuse_from_release_train: false`), kèm bằng chứng backup (`backup_file`, `backup_sha256` 64 hex).
7. `HEALTHCHECK`: có `healthcheck_note` (và `healthcheck_passed !== false`).
8. `INCIDENT_POSTMORTEM`: có `postmortem_note` và `incident_report_ref` (`docs/…` hoặc URL GitHub).
9. `CANCELLED`: huỷ được từ mọi trạng thái trước `PRODUCTION_DEPLOY`, cần `cancel_reason`.

## 2. Chốt bảo vệ nhiều lớp

- **Contracts (`planHotfixTransition`):** kiểm tra chuyển bước thuần, allowlist khoá evidence từng bước (tối đa 16 KiB ở CLI), redact ghi chú text trước khi lưu.
- **Database (`0034_hotfixes`):**
  - `hotfixes`: ràng buộc định dạng `incident_id`, `branch_name`, `UNIQUE (project_id, incident_id)`, FK ghép `(project_id, org_id)` và `(manifest_id, project_id, org_id)`.
  - Trigger `hotfixes_enforce_transition`: khoá thứ tự chuyển trạng thái, bắt buộc manifest `kind = emergency_hotfix`, khoá bất biến `incident_id`/`org_id`/`project_id`, và `forbid_mutation` chặn `DELETE`/`TRUNCATE`.
  - `hotfix_events`: append-only (chặn `UPDATE`/`DELETE`/`TRUNCATE` bằng `forbid_mutation`).
- **CLI (`admin release hotfix`):** yêu cầu user nằm trong `user_allowlist`, nạp policy qua `loadReleasePolicy` (lỗi policy → exit 3), ghi audit (`release.hotfix_opened`, `release.hotfix_advanced`, `release.hotfix_manifest_attached`, `release.hotfix_refused`).
