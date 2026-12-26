# Release 0.13.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #399. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `f554be1` | `sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110` (`git show f554be1:docs/releases/0.13/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt theo release summary + D1 do Owner dán (`manifest_target_sha`, `api_image`, `web_image` khớp manifest) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `ci` 51877117242 và `build-image` 51877117248 trên `7611f45` đều `success` (Claude đối chiếu bằng GitHub API khi soạn hồ sơ) |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-26T02:27:20Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-399-uat-8082553422` | `pr-399-prod-8082328892` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-26T02:33:38Z` | `2026-12-26T02:20:49Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110` | `sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110` |
| `target_sha` | `7611f45f93065c1d3666d4061e607499eef4e6a4` | `7611f45f93065c1d3666d4061e607499eef4e6a4` |
| `pipeline_run_id` | `51877117242` | `51877117242` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/399#issuecomment-8082553422 | https://github.com/residoken-wq/aidevteam/pull/399#issuecomment-8082328892 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
