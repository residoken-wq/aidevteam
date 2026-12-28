# Release 0.14.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #421. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `4dd4044` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` (`git show 4dd4044:docs/releases/0.14.0/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt theo release summary và D1 Owner dán (`manifest_target_sha`, `api_image`, `web_image` khớp manifest) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `ci` 52055188620 và `build-image` 52055188305 trên `81e395e` đều `success` (Claude đối chiếu bằng GitHub API ngày 28/12/2026) |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-27T10:04:16Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-421-uat-8117589606` | `pr-421-prod-8117527796` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-27T10:04:29Z` | `2026-12-27T10:01:09Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` |
| `target_sha` | `81e395edc7958abd17807af34528edb9db25519b` | `81e395edc7958abd17807af34528edb9db25519b` |
| `pipeline_run_id` | `52055188620` | `52055188620` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/421#issuecomment-8117589606 | https://github.com/residoken-wq/aidevteam/pull/421#issuecomment-8117527796 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
