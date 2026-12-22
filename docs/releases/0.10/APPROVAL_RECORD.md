# Release 0.10.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #338. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong danh sách người duyệt viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `7a95178` | `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749` (Claude tính lại bằng `computeReleaseManifestDigest` trên blob đã commit) |
| `target_sha` + image trên VPS khớp manifest | Đạt theo output Owner dán: D1 `images are 0.10.0`. Output bước 1 (A8 đăng ký digest) không có trong hồ sơ: `UNVERIFIED` |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `ci` `50862231546` và `build-image` `50862231281` trên `cb775a7`: success (Claude đối chiếu GitHub API ngày 22/12/2026) |
| Deploy trong TTL | Đạt: bước 3 xong trước comment `/approve-uat` 02:16:33Z, tức chưa tới 22 phút sau approval production (TTL 120 phút) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-338-uat-7934135882` | `pr-338-prod-7933649116` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-22T02:16:33Z` | `2026-12-22T01:54:52Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749` | `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749` |
| `target_sha` | `cb775a792a676cbc62a4172dc84064382022445c` | `cb775a792a676cbc62a4172dc84064382022445c` |
| `pipeline_run_id` | `50862231546` | `50862231546` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/338#issuecomment-7934135882 | https://github.com/residoken-wq/aidevteam/pull/338#issuecomment-7933649116 |
| `recorded_at` | 22/12/2026 sau 02:16:33Z (Claude đối chiếu API) | 22/12/2026 ~01:56Z (Claude đối chiếu API, trước bước 3) |
| Người vận hành ghi (GitHub user ID số) | Claude soạn; Owner `228839459` xác nhận khi merge PR này | Như cột UAT |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.

## 4. Ghi chú

- `/approve-uat` lúc 09:16:33 giờ VN. Phạm vi UAT theo xác nhận của Owner; Claude không có danh sách ca đã chạy.
