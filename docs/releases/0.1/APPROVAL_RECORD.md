| Người vận hành ghi (GitHub user ID số) | `228839459` | `228839459` || `recorded_at` | `2026-12-04T01:49:53Z` | `2026-12-04T01:49:53Z` || `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/84#issuecomment-7341916473 | https://github.com/residoken-wq/aidevteam/pull/84#issuecomment-7340930134 || `pipeline_run_id` | `46627477499` | `46627477499` || `target_sha` | `699365c76c31a07d6237cec5715e0774b7406ec3` | `699365c76c31a07d6237cec5715e0774b7406ec3` || `release_manifest_digest` | `sha256:fba904a73ad888786f12bbd31e399c3f24f3a35553b89ad59bf504cf16c61b3e` | `sha256:fba904a73ad888786f12bbd31e399c3f24f3a35553b89ad59bf504cf16c61b3e` || `project_id` | `aidevteam` | `aidevteam` || `timestamp` | `2026-12-02T10:04:21Z` | `2026-12-02T09:27:36Z` || `decision` | `APPROVE` | `APPROVE` || `approver_id` (GitHub user ID số) | `228839459` | `228839459` || `approval_id` | `rel-0.1-uat-20261202` | `rel-0.1-prod-20261202` |# Release 0.1 — Approval record (MẪU, CHƯA CÓ BẢN GHI)

> **Trạng thái: `RECORDED`** · Bản ghi điền 2026-12-04 theo **xác nhận của người vận hành/Owner (`228839459`) trong phiên** ("tao xác nhận nội dung APPROVAL_RECORD"); Claude soạn giá trị từ đối chiếu GitHub API và `deploy.log`, **không** tự duyệt.
> Người vận hành (con người) điền file này **sau khi** đối chiếu comment `/approve-uat <digest>` / `/approve-production <digest>` của Owner trên PR manifest (CLAUDE.md §5.5). Claude **không** điền, không giả lập approval (§2 quy tắc 2, 6).
> Teams/chat không phải nguồn approval (§2 quy tắc 7). Nguồn duy nhất: comment trên PR manifest.

## 1. Các trường (theo `policies/approval-policy.yaml` v1.0.1)

"Approval record (9 trường)" theo §5.5 = `approval_record.required_fields` của policy v1.0.1 (đưa vào repo 27/11/2026). Cột "DB" là cột tương ứng của bảng `release_approvals` (migration 0001).

| # | Trường (policy) | Giá trị hợp lệ | Cột DB | Khớp? |
|---|---|---|---|---|
| 1 | `approval_id` | ID duy nhất của bản ghi | `id` (uuid) | Có |
| 2 | `approver_id` | GitHub user ID **số** của người duyệt (không dùng username, CLAUDE.md §9) | `approver_github_user_id` | Có |
| 3 | `decision` | `APPROVE` / `REJECT` / `REQUEST_CHANGES` | `decision` (`approved` / `rejected`) | **Thiếu `REQUEST_CHANGES`** |
| 4 | `timestamp` | Thời điểm comment (ISO 8601, ghi rõ múi giờ) | `decided_at` | Có |
| 5 | `project_id` | Project của release | — | **Không có cột** |
| 6 | `environment` | `uat` / `production` (O-05) | `environment` | Có |
| 7 | `release_manifest_digest` | `sha256:<64 hex>`, khớp digest trong comment | `release_manifest_digest` | Có |
| 8 | `target_sha` | 40 ký tự hex, khớp manifest | `target_sha` | Có |
| 9 | `pipeline_run_id` | Run CI xanh của `target_sha` | `pipeline_run_id` | Có |

Thêm ngoài 9 trường (bằng chứng): `source_comment_url` (`https://github.com/<owner>/<repo>/pull/<n>#issuecomment-<n>`), `recorded_at`, người vận hành ghi. Hai chỗ lệch (`REQUEST_CHANGES`, `project_id`) sửa trong P6-05 bằng migration; với Release 0.1, `project_id` ghi tay là project Control Center.

## 2. Đối chiếu trước khi ghi (người vận hành)

- [x] Comment do đúng tài khoản Owner viết: so **GitHub user ID số** (không chỉ username).
- [x] Digest trong comment = digest manifest tính lại từ commit PR manifest (lệnh ở `RELEASE_MANIFEST.md` §8).
- [x] `target_sha` + digest image trong manifest = thứ sắp deploy (`deploy.sh --dry-run`).
- [x] `pipeline_run_id` là run xanh của đúng `target_sha`.
- [x] Comment còn trong hạn `ttl_minutes` = **120 phút** (D-2026-12-02-07) tính từ thời điểm comment tới lúc chạy `deploy.sh` thật.
- [x] Release Policy áp dụng đã có trong repo, hoặc Owner đã ký ngoại lệ bằng văn bản cho 0.1 (§5.5).

## 3. Bản ghi

Đối chiếu (Claude, GitHub API 02/12/2026): cả hai comment do user ID `228839459` viết trên PR manifest #84, không sửa sau khi đăng, digest khớp `RELEASE_MANIFEST.md` tại `main`. Deploy thật `result=OK` lúc 2026-12-02T09:39:29Z (12 phút sau `/approve-production`, trong TTL 120 phút). UAT ký **sau** deploy theo ngoại lệ E-2. Thứ tự: production 09:27:36Z → deploy 09:39:29Z → UAT 10:04:21Z.

| Trường | UAT | Production |
|---|---|---|
| `approval_id` | | |
| `approver_id` (GitHub user ID số) | | |
| `decision` | | |
| `timestamp` | | |
| `project_id` | | |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | | |
| `target_sha` | | |
| `pipeline_run_id` | | |
| `source_comment_url` | | |
| `recorded_at` | | |
| Người vận hành ghi (GitHub user ID số) | | |

Ghi chú: Release 0.1 chưa có approval service ghi vào bảng `release_approvals` (P6-05/P6-08, sau 0.1). Nếu muốn bản ghi hiện ở Approval Center, việc chèn vào DB là thao tác trên hệ thống thật → cần Owner duyệt riêng, không làm tự động.
