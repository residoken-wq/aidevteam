# Release 0.15.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #458. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `558572a` | `sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` (`git show 558572a:docs/releases/0.15.0/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Khớp theo output bước 3 Owner dán (`manifest_target_sha`, `api_image`, `web_image`, D1 "images are 0.15.0"); Claude không truy cập VPS |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: Claude đối chiếu GitHub API ngày 28/12, `ci` 52265447135 và `build-image` 52265447074 `completed / success` trên `9582215` |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-28T14:19:08Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-458-uat-8153259926` | `pr-458-prod-8153090443` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-28T14:19:25Z` | `2026-12-28T14:13:21Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` | `sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` |
| `target_sha` | `95822153a8feb09aacb0f20fcd0bf659274f341a` | `95822153a8feb09aacb0f20fcd0bf659274f341a` |
| `pipeline_run_id` | `52265447135` | `52265447135` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/458#issuecomment-8153259926 | https://github.com/residoken-wq/aidevteam/pull/458#issuecomment-8153090443 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
