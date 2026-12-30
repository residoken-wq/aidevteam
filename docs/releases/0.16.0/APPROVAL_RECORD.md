# Release 0.16.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #483. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `18c0c89` | `sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64` (`git show 18c0c89:docs/releases/0.16.0/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Khớp theo output bước 3 Owner dán (`manifest_target_sha`, `api_image`, `web_image`, D1 "images are 0.16.0"); Claude không truy cập VPS |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: Claude đối chiếu GitHub API ngày 30/12, `ci` 52500392717 và `build-image` 52500392889 `completed / success` trên `c790a9b` |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-30T01:47:36Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-483-uat-8206794054` | `pr-483-prod-8206040262` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-30T02:00:45Z` | `2026-12-30T01:24:57Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64` | `sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64` |
| `target_sha` | `c790a9b6b0f7976423d6d57c712283f065e46d1c` | `c790a9b6b0f7976423d6d57c712283f065e46d1c` |
| `pipeline_run_id` | `52500392717` | `52500392717` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/483#issuecomment-8206794054 | https://github.com/residoken-wq/aidevteam/pull/483#issuecomment-8206040262 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
