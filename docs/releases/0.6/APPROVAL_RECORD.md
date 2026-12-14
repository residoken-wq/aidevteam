# Release 0.6.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #232. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `1ee2c72` | `sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec` (`git show 1ee2c72:docs/releases/0.6/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt: `release.sh` summary và `docker compose ps` (Owner dán trong phiên) chạy đúng 2 image của manifest |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `49138604114` (ci) và `49138604311` (build-image) `success` trên `83df9e4` (Claude đối chiếu `gh run view` 14/12) |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-14T01:46:50Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-232-uat-7685589849` | `pr-232-prod-7684659136` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-14T02:29:26Z` | `2026-12-14T01:33:23Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec` | `sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec` |
| `target_sha` | `83df9e45c9fb3c8a410daaf7fb8131dbc3c55225` | `83df9e45c9fb3c8a410daaf7fb8131dbc3c55225` |
| `pipeline_run_id` | `49138604114` | `49138604114` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/232#issuecomment-7685589849 | https://github.com/residoken-wq/aidevteam/pull/232#issuecomment-7684659136 |
| `recorded_at` | `2026-12-14` (Claude soạn bản ghi; chờ Owner xác nhận) | `2026-12-14` (Claude soạn bản ghi; chờ Owner xác nhận) |
| Người vận hành ghi (GitHub user ID số) | `228839459` (Owner chạy runbook) | `228839459` (Owner chạy runbook) |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
