# Release 0.11.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #362. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `190747c` | `sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57` (`git show 190747c:docs/releases/0.11/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | UNVERIFIED (cần Owner xác nhận từ VPS) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | UNVERIFIED (không đối chiếu lại CI run trong script report) |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-23T06:55:42Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-362-uat-7984260262` | `pr-362-prod-7982943830` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-23T07:43:47Z` | `2026-12-23T06:54:16Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57` | `sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57` |
| `target_sha` | `ae2352ce99cf3785d034423a4377f620badfb15e` | `ae2352ce99cf3785d034423a4377f620badfb15e` |
| `pipeline_run_id` | UNVERIFIED | UNVERIFIED |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/362#issuecomment-7984260262 | https://github.com/residoken-wq/aidevteam/pull/362#issuecomment-7982943830 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
