# Release 0.9.2: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #314. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `05f3b50` | `sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f` (`git show 05f3b50:docs/releases/0.9.2/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt theo output Owner dán: `Manifest OK (release_version=0.9.2, target_sha=9e70064…)`, image ở `[6/8]` khớp `manifest.json`, D1 `images are 0.9.2`, A8 đăng ký đúng digest |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: Claude đối chiếu GitHub API ngày 21/12/2026, `ci` `50738662466` và `build-image` `50738662468` trên `9e70064`: success |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-21T07:13:11Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-314-uat-7904666612` | `pr-314-prod-7904559138` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-21T07:14:37Z` | `2026-12-21T07:09:19Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f` | `sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f` |
| `target_sha` | `9e700640ccded8fcbed854a612f289a4ddd1b4ba` | `9e700640ccded8fcbed854a612f289a4ddd1b4ba` |
| `pipeline_run_id` | `50738662466` | `50738662466` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/314#issuecomment-7904666612 | https://github.com/residoken-wq/aidevteam/pull/314#issuecomment-7904559138 |
| `recorded_at` | `2026-12-21T07:15:47Z` (Claude đối chiếu API) | `2026-12-21T07:10:15Z` (Claude đối chiếu API, trước bước 3) |
| Người vận hành ghi (GitHub user ID số) | Claude soạn; Owner `228839459` xác nhận khi merge PR này | Như cột UAT |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.

## 4. Ghi chú

- Thứ tự đúng §5.0: bước 1 `STEP 1 DONE` → comment `/approve-production` (07:09:19Z) → Claude đối chiếu khớp (07:10:15Z) → bước 3 (deploy `[6/8]` 07:12:51Z, 3 phút 32 giây sau comment, trong TTL 120 phút).
- `/approve-uat` lúc 07:14:37Z, khoảng 1 phút 26 giây sau `result=OK` (07:13:11Z). Phạm vi UAT theo xác nhận của Owner; Claude không có danh sách ca đã chạy.
