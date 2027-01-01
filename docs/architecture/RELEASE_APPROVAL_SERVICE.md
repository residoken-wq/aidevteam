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

## Hiệu lực approval (P6-09)

Biên nhận trong `release_approvals` là bất biến (trigger `forbid_mutation` chặn `UPDATE`/`DELETE`/`TRUNCATE`). Việc mất hiệu lực không sửa hay xoá hàng DB mà được tính lúc kiểm tra qua hàm thuần `evaluateApprovalEligibility` (`packages/contracts/src/release-eligibility.ts`), theo nguyên tắc fail closed:

1. **Cấu hình policy & manifest:**
   - `policy.approval_record.ttl_minutes === null` (không hard-code 120) → `ttl_not_configured`.
   - `environment === "production"` yêu cầu `policy.release_train.require_owner_approval_before_production === true` → `policy_invalid`.
   - `manifestMatchesEffectivePolicy(manifest, policy)` phải đúng (`1.0.2`) → `policy_version_mismatch`.
2. **Lọc biên nhận theo scope:** chỉ lấy biên nhận của đúng `project_id`, `environment` và `decision === "approved"`. Không có biên nhận nào → `no_approval`.
3. **Từ chối sau khi duyệt:** nếu có biên nhận `rejected` cho cùng `project_id`, `environment` và `release_manifest_digest` với `decided_at >= decided_at` của biên nhận `approved` mới nhất cho digest đó → `rejected_after_approval`.
4. **Ràng buộc artifact, run, TTL và danh sách người duyệt:** chọn biên nhận `approved` mới nhất (`decided_at DESC, id DESC`) thoả đồng thời:
   - `target_sha === deployRequest.targetSha` (so sánh chuỗi chính xác, không cắt ngắn) → `target_sha_changed`;
   - `release_manifest_digest === deployRequest.manifestDigest` → `manifest_changed`;
   - `pipeline_run_id === deployRequest.pipelineRunId` (luôn kiểm tra theo CLAUDE.md §9) → `pipeline_run_changed`;
   - `now < decided_at + ttl_minutes` (`now === expiresAt` coi là hết hạn) → `approval_expired`;
   - `approver_github_user_id` nằm trong `policy.approval_channel.allowed_approver_user_ids` → `approver_not_in_policy`;
   - hai điều kiện tra từ DB ở mục "Biên nhận đã dùng và người duyệt bị gỡ" bên dưới (`receipt_already_deployed`, `approver_not_in_allowlist`).
   Nếu không biên nhận nào thoả toàn bộ điều kiện, trả về hợp các lý do (đã sắp xếp ổn định) của riêng biên nhận gần nhất.
5. **CLI kiểm tra (`packages/db`):**
   - Lệnh: `admin release eligibility <org_slug> <project_slug> <environment> <manifest_digest> <target_sha> <pipeline_run_id>`.
   - Đọc policy từ `APPROVAL_POLICY_FILE` bằng `loadReleasePolicy` dùng chung (`packages/db/src/policy-loader.ts`); đọc biên nhận bằng truy vấn tham số hoá theo `org_id`, `project_id` và `digest`/`manifest_id`.
   - In đúng một dòng `eligible=true receipt=<uuid> approver=<id> expires_at=<iso>` (exit `0`) hoặc `eligible=false reasons=a,b` (exit `1`, hoặc exit `3` khi policy lỗi); exit `2` khi tham số sai.
   - Ghi sự kiện audit `release.eligibility_checked` (không ghi dữ liệu người dùng ngoài ID số).

### Biên nhận đã dùng và người duyệt bị gỡ (GATE-FIX-1)

Owner quyết định ngày 01/01/2027. Áp dụng giống nhau cho `release gate` và `release eligibility` (cùng hàm `loadReceiptChecks` trong `packages/db/src/admin.ts`), để lệnh kiểm tra trước không báo đạt khi gate sẽ từ chối:

- **`receipt_already_deployed`:** đã có dòng `deployment_records` loại `deployed` trỏ tới biên nhận này.
  - Dòng `withdrawn` hoặc lần deploy khác ghi sau đó không trả lại biên nhận. Muốn deploy lại, kể cả sau rollback, Owner phải duyệt lại.
  - Biên nhận đã dùng cũng vô hiệu mọi biên nhận của cùng manifest có `decided_at` bằng hoặc sớm hơn nó. Nếu không, hai comment duyệt trùng nhau sẽ cho deploy hai lần.
  - Biên nhận chưa dùng và mới hơn vẫn được chọn, nếu đạt các điều kiện còn lại.
  - Release đã qua gate nhưng lỗi trước khi ghi bản ghi deploy thì chưa có dòng nào, nên chạy lại vẫn qua. Gate không giữ chỗ biên nhận; chống chạy song song vẫn dựa vào `flock` trong `release.sh`. Bản ghi được viết sau smoke check, nên một bản deploy thành công nhưng ghi lỗi cũng chưa bị coi là đã dùng.
- **`approver_not_in_allowlist`:** người duyệt không có trong `user_allowlist` tại lúc kiểm tra, dù vẫn có trong policy. `allowlist remove` xoá hẳn dòng, nên thêm lại người đó thì biên nhận còn trong TTL có hiệu lực trở lại.
- **DB chưa migrate:** `release.sh` chạy gate bằng image mới trước khi migrate. Nếu `to_regclass('deployment_records')` trả `NULL` (DB trước migration 0067) thì chưa thể có bản ghi deploy nào và quy tắc đầu không chặn. Mọi lỗi DB khác làm lệnh thất bại, không in `gate=pass`.
- **Không áp dụng ở hai nơi khác dùng chung `evaluateApprovalEligibility`:**
  - Bước hotfix `PRODUCTION_DEPLOY`: gate đòi hotfix còn ở `AWAITING_SEPARATE_OWNER_APPROVAL`, nên bước này diễn ra sau gate và có thể sau khi đã ghi bản ghi deploy.
  - Hàng đợi ở Approval Center: chỉ để xem, nên vẫn có thể hiện "còn hiệu lực" cho biên nhận mà gate sẽ từ chối.

## Gate lúc deploy (P6-08)

Tại thời điểm deploy trên VPS, cổng kiểm tra runtime buộc yêu cầu triển khai phải khớp chính xác SHA, digest manifest JSON chuẩn hoá, pipeline run, bộ image ref và trạng thái release train / hotfix cùng biên nhận approval còn hiệu lực (tất cả đều fail closed):

1. **Hàm thuần `evaluateDeployGate` (`packages/contracts/src/deploy-gate.ts`):**
   - Gom mọi lý do từ chối và sắp xếp ổn định:
     - `digest_mismatch`: `computeReleaseManifestDigest(manifest)`, `storedDigest` và `request.manifestDigest` không trùng khớp tuyệt đối.
     - `target_sha_mismatch`: `manifest.target_sha !== request.targetSha`.
     - `image_mismatch`: tập `{name -> ref}` của request không bằng đúng tập trong manifest (thiếu, thừa, trùng tên hoặc lệch ref từng ký tự).
     - `pipeline_run_not_in_manifest`: `request.pipelineRunId` không nằm trong `manifest.pipeline_runs[].run_id`.
     - `policy_version_mismatch`: `manifestMatchesEffectivePolicy(manifest, policy)` trả `false`.
     - Với `kind = "release_train"`: gọi `planReleaseTrain(policy, now)` (trả lý do của planner nếu không hợp lệ); `train` rỗng hoặc khác ngày train hôm nay → `train_missing`; `train.state !== "manifest_attached"` hoặc `train.manifestId !== manifestId` → `train_manifest_mismatch`.
     - Với `kind = "emergency_hotfix"`: `hotfix` rỗng, `hotfix.state !== "AWAITING_SEPARATE_OWNER_APPROVAL"` hoặc `hotfix.manifestId !== manifestId` → `hotfix_not_ready`.
     - Gọi `evaluateApprovalEligibility(..., environment: "production", ...)` với `deployRequest` lấy từ request; nếu không eligible thì thêm `approval:<lý do P6-09>`, gồm `approval:receipt_already_deployed` và `approval:approver_not_in_allowlist`. Đầu vào `receiptChecks` là bắt buộc ở gate.
2. **CLI (`packages/db`):**
   - Lệnh: `admin release gate <org_slug> <project_slug> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image>`.
   - Đọc manifest theo `(org_id, project_id, digest)`, kiểm tra canonical JSON như P6-09; đọc `release_approvals`, `release_trains` (theo `planReleaseTrain`) hoặc `hotfixes` gắn manifest đó, và `deployment_records` (nếu bảng đã có) bằng truy vấn tham số hoá có `org_id`; đọc `user_allowlist` (bảng chung toàn hệ thống, không có `org_id`) theo ID người duyệt.
   - In đúng một dòng `gate=pass receipt=<uuid> expires_at=<iso>` (exit `0`) hoặc `gate=refused reasons=a,b` (exit `1`, hoặc exit `3` khi policy lỗi); exit `2` khi tham số sai hoặc không thấy manifest.
   - Ghi audit `release.deploy_gate_checked` (digest, `target_sha`, `pipeline_run_id`, image ref, kết quả, lý do; không ghi dữ liệu người dùng ngoài ID số).
3. **Tích hợp vào `deploy/release.sh`:**
   - Bước `[2b] Deploy gate` chạy sau Pull và trước kiểm tra cờ, backup, migrate, deploy (kể cả khi `--dry-run`); fail closed khi gate thoát khác 0 và không có cờ bỏ qua khi đã cấu hình đủ 5 khoá gate (`GATE_ORG`, `GATE_PROJECT`, `MANIFEST_DIGEST`, `TARGET_SHA`, `PIPELINE_RUN_ID`).
   - Khi thiếu cả 5 khoá gate (giai đoạn 1 chưa bật xác minh comment tự động), phải truyền tường minh `--manual-approval` (không trộn chung với khoá gate).
