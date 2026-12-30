# Release 0.16.1: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn từ GitHub API và output Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #500. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Người viết comment nằm trong danh sách người duyệt (ID số) | Production và UAT: `228839459`, đạt |
| Comment chưa bị sửa (`created_at == updated_at`) | Production và UAT: đạt |
| Digest trong comment = digest manifest đã đăng ký ở A8 | `sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0`, đạt |
| `target_sha` + image trên VPS khớp manifest | Khớp theo output bước 3 Owner dán; Claude không truy cập VPS |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `ci` 52679129523 và `build-image` 52679129582 `success` trên `2cbc5da` |
| Deploy trong TTL 120 phút | Đạt: duyệt `09:21:30Z`, deploy `10:44:55Z` |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-500-uat-8223107264` | `pr-500-prod-8216280627` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-30T13:55:03Z` | `2026-12-30T09:21:30Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0` | `sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0` |
| `target_sha` | `2cbc5daaf5aed90440b522fadd153d759e8b4fd8` | `2cbc5daaf5aed90440b522fadd153d759e8b4fd8` |
| `pipeline_run_id` | `52679129523` | `52679129523` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/500#issuecomment-8223107264 | https://github.com/residoken-wq/aidevteam/pull/500#issuecomment-8216280627 |
| `recorded_at` | UNVERIFIED | UNVERIFIED |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 3. Comment `/approve-*` không được ghi nhận

| Comment | Thời điểm | Lý do |
|---|---|---|
| https://github.com/residoken-wq/aidevteam/pull/500#issuecomment-8218348632 | `2026-12-30T10:45:54Z` | Nội dung bắt đầu bằng `then ` trước `/approve-uat`, không đúng cú pháp (`command_must_be_exact: true`, policy 1.0.4). Sửa comment cũng không hợp lệ (`edited_comment_is_invalid: true`); Owner đã gửi comment mới hợp lệ lúc `2026-12-30T13:55:03Z` |
