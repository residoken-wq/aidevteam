# Release Approval Verification Service (P6-05)

## Tổng quan (O-01, O-07)

Giai đoạn 1 sử dụng comment trên PR manifest làm kênh duyệt duy nhất:

- `/approve-uat <digest>`
- `/approve-production <digest>`

Không có endpoint API, nút bấm hay form nào để con người hoặc AI tự ghi quyết định. Approval Center (`GET /approvals`, `GET /approvals/:id`) giữ nguyên chế độ chỉ đọc; OpenAPI không thay đổi.

## Luồng xử lý và ranh giới tin cậy

1. **Webhook & Sync (`GithubSyncService`):**
   - Event `issue_comment` với `action = "created"`, có `issue.pull_request`, và `comment.body` bắt đầu bằng `/approve-` được xếp hàng idempotent vào `release_approval_verifications` (`state = 'pending'`, `ON CONFLICT (comment_id) DO NOTHING`).
   - Bảng hàng đợi **không lưu `body` comment** và không lưu danh tính người gửi từ webhook payload.
2. **Xác minh từ GitHub API (`ApprovalVerifyService` + `ApprovalVerifyLoop`):**
   - Claim theo lô bằng `FOR UPDATE SKIP LOCKED`, lease 5 phút.
   - Lấy installation access token giới hạn `repository_ids = [repo_id]` với quyền tối thiểu `issues: read` + `metadata: read`.
     - `UNVERIFIED`: Cần đối chiếu lại với tài liệu chính thức [GitHub REST API — Get an issue comment](https://docs.github.com/en/rest/issues/comments#get-an-issue-comment) khi triển khai GitHub App thật.
   - Gọi `GET /repos/{owner}/{repo}/issues/comments/{comment_id}` để lấy bản hiện tại của comment.
   - Quyết định thuần (`decideApprovalReceipt`) fail closed theo thứ tự:
     - `not_a_command`: body (bỏ khoảng trắng/xuống dòng ở cuối) không khớp `^/approve-(uat|production) sha256:[0-9a-f]{64}$`;
     - `allowlist_empty`: `RELEASE_APPROVER_GITHUB_IDS` rỗng;
     - `author_not_user`: `user.type !== "User"` (mọi bot/GitHub App đều bị từ chối);
     - `approver_not_allowed`: `user.id` không nằm trong `RELEASE_APPROVER_GITHUB_IDS`;
     - `comment_edited`: `updated_at !== created_at`;
     - `repo_not_linked`: repo chưa liên kết duy nhất một project trong `project_repositories`;
     - `manifest_not_found`: không tìm thấy `release_manifests` của project với `digest` tương ứng.
   - Nếu hợp lệ: trong **một transaction**, chèn `release_approvals` (`ON CONFLICT (source_comment_id) DO NOTHING`), chuyển hàng đợi sang `recorded`, ghi audit `release.approval_recorded` (không lưu body).
   - Nếu bị từ chối: chuyển sang `rejected` kèm `reason`, ghi audit `release.approval_rejected`.
   - Lỗi mạng / 5xx / rate limit: tăng `attempts` và trả về `pending`; quá 5 lần (`attempts >= 5`) chuyển sang `failed` kèm audit `release.approval_failed`.

## Quy tắc chọn `pipeline_run_id`

Từ `canonical_json` của `release_manifests`:
1. Sắp xếp `pipeline_runs` theo thứ tự canonical (`workflow` rồi `run_id`, so sánh theo Unicode code point sau chuẩn hóa NFC).
2. Lấy `run_id` của run có `workflow === "ci"`.
3. Nếu manifest không có run `ci`, lấy `run_id` của run đầu tiên sau khi sắp xếp canonical.

## Bất biến & Migration 0032

- `release_approvals` giữ nguyên trigger `forbid_mutation` (`BEFORE UPDATE OR DELETE` và `BEFORE TRUNCATE`), bổ sung `project_id`, `manifest_id` (FK ghép cùng project/org tới `release_manifests`), `source_comment_id` (`UNIQUE`), `source_repo_id`.
- Migration `0032_release_approval_receipts.up.sql` fail closed (`RAISE EXCEPTION`) nếu `release_approvals` đã có dữ liệu.

## Cờ bật và Notification (O-08 / R-11)

- `RELEASE_APPROVAL_VERIFY_ENABLED` **tắt mặc định (`false`)**.
  - Khi cờ tắt: `ApprovalVerifyLoop` không chạy và **không gọi GitHub API**; webhook sync vẫn chỉ xếp hàng ID comment (`pending`) vào `release_approval_verifications` (không lưu body).
- Khi cờ bật: `RELEASE_APPROVER_GITHUB_IDS` bắt buộc phải có ít nhất 1 GitHub user ID số hợp lệ (rỗng hoặc sai định dạng sẽ lỗi khi khởi động).
- `ApprovalNotificationPort.notify(...)` được gọi cho mọi lệnh đã xử lý (`recorded` lẫn `rejected`). Bản mặc định `LogApprovalNotificationPort` ghi một dòng log đã redact (không body, không token).
- Trong policy hiện hành (`policies/approval-policy.yaml`), `audit.notification_channels` là `[]`. Kênh notification thật là việc của các task sau (`P6-10` / `P7-06`), và là điều kiện bắt buộc trước khi bật `RELEASE_APPROVAL_VERIFY_ENABLED=true` trên production (O-08 / R-11).
