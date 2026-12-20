# Release 0.9.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ GitHub API (`pnpm release:report`) và output Owner dán trong phiên 20/12/2026.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #277. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản được phép viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"`, chưa bị sửa (`created_at == updated_at`) | Đạt trên cả hai comment (GitHub API, 20/12) |
| Digest trong comment = digest manifest | `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867` (`docs/releases/0.9/manifest.json`, head `4c606d3` của PR #277) |
| `target_sha` + image trên VPS khớp manifest | Đạt: `release.sh --manifest` in `Manifest OK` ở dry-run; sau deploy `/opt/aidevteam/release.env` có `IMAGE_API`/`IMAGE_WEB` đúng 2 digest 0.9 (kiểm D1, output Owner dán) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `50563085301` (ci) và `50563085266` (build-image) `success` trên `03e2df3` (GitHub API) |
| Deploy trong TTL | Đạt: approval `06:48:08Z`, TTL 120 phút tới `08:48:08Z`; `deploy.log` ghi `2026-12-20T06:49:30Z action=deploy result=OK` (api 0.9 khởi động `06:49:28Z`) |
| Thứ tự B2 | Owner chạy bước release **trước** khi Claude đối chiếu comment. Claude đối chiếu ngay sau đó (khoảng `06:50Z`): đạt mọi điều kiện. Ghi lại để lần sau gửi link trước khi chạy |
| Khung train | Khung `14:00` ngày 20/12/2026; comment `13:48` giờ VN, deploy sau `13:45` (script chặn trước `13:45`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-277-uat-7882169700` | `pr-277-prod-7882132450` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-20T06:51:17Z` | `2026-12-20T06:48:08Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867` | `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867` |
| `target_sha` | `03e2df3b263623d6fea23adca78c64547ae9574c` | `03e2df3b263623d6fea23adca78c64547ae9574c` |
| `pipeline_run_id` | `50563085301` | `50563085301` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/277#issuecomment-7882169700 | https://github.com/residoken-wq/aidevteam/pull/277#issuecomment-7882132450 |
| `recorded_at` | `2026-12-20` (Claude soạn; chờ Owner xác nhận) | `2026-12-20` (Claude soạn; chờ Owner xác nhận) |
| Người vận hành ghi (GitHub user ID số) | `228839459` (Owner chạy runbook) | `228839459` (Owner chạy runbook) |

## 3. Phạm vi UAT đã ký

Owner xác nhận trong phiên: **"đã kiểm các mục chặn 1–6, chưa chạy 33 ca chi tiết"**.

- Mục chặn 1–6 của runbook (đăng nhập + dashboard, trang dự án + Kanban, tạo task từ mẫu, giao việc mock tới `SUCCEEDED`, `/approvals` chỉ đọc có manifest 0.9, `/guide`): **PASS** theo Owner.
- 33 ca `UAT-09-01…33` trong `UAT_CHECKLIST.md`: **UNVERIFIED** (chưa chạy).
- Comment `/approve-uat` lúc `06:51:17Z`, 3 phút sau approval production.

## 4. Comment `/approve-*` bị từ chối

Không có.
