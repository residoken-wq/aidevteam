# Release 0.12.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #380. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `cc18703` | `sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e` (`git show cc18703:docs/releases/0.12/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt: output bước 3 do Owner dán (`Manifest OK … target_sha=f48d7e0…`, `D1 images are 0.12.0`, summary `api_image`/`web_image` đúng digest) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `ci` 51709187094 và `build-image` 51709187116 trên `f48d7e0` đều `success` (Claude đối chiếu bằng GitHub API khi soạn hồ sơ) |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-25T03:47:22Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-380-uat-8055765045` | `pr-380-prod-8054921046` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-25T04:21:31Z` | `2026-12-25T03:40:19Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e` | `sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e` |
| `target_sha` | `f48d7e076a93fe1bcd3c25892acd2a26e5d7690f` | `f48d7e076a93fe1bcd3c25892acd2a26e5d7690f` |
| `pipeline_run_id` | `51709187094` | `51709187094` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/380#issuecomment-8055765045 | https://github.com/residoken-wq/aidevteam/pull/380#issuecomment-8054921046 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
