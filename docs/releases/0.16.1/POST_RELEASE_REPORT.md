# Release 0.16.1: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ GitHub API và output bước 1, bước 3 Owner dán trong phiên ngày 30/12/2026.
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.16.1` |
| `target_sha` | `2cbc5daaf5aed90440b522fadd153d759e8b4fd8` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:16ed4b9b1a64d45831843bcbda6dc5d7f90d891db37321b1bca17760215211d7` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:6d63d3dcb7c9c078aec7698fc5201358fa25063d510ecc5c352e17257eaedd42` |
| `pipeline_run_id` | `52679129523` (ci) · `52679129582` (build-image). Claude đối chiếu bằng GitHub API ngày 30/12: cả hai `success` trên `2cbc5da` |
| `release_manifest_digest` | `sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0` (PR #500, head `5795610c7916e740499718e5a64d25162c6c5a80`) |
| Môi trường | production, lô khung `17:00` ngày 30/12/2026 (lô thứ 2 trong ngày). Deploy `2026-12-30T10:44:55Z`, tức 17:44 giờ VN |
| Bản trước (để rollback) | 0.16.0 `c790a9b6b0f7976423d6d57c712283f065e46d1c` (`/etc/aidevteam/release-0.16.0.env`) |

## 2. Approval (nguồn: comment trên PR #500, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/500#issuecomment-8216280627 | `228839459` | `2026-12-30T09:21:30Z` | `RECORDED` (đúng cú pháp, digest khớp, chưa sửa, deploy sau khoảng 83 phút, trong TTL 120 phút) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/500#issuecomment-8223107264 | `228839459` | `2026-12-30T13:55:03Z` | `RECORDED` (đúng cú pháp, digest khớp, chưa sửa). Comment trước đó sai cú pháp, xem `APPROVAL_RECORD.md` §3 |

## 3. Diễn biến

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| 2026-12-30T07:35:35Z | PR hồ sơ #500 merge vào `main` | GitHub API |
| 2026-12-30, trước 09:21Z | Bước 1 `release-prepare.sh`: A1–A9 OK. Checksum khớp; cờ đúng 3 (`CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED`); migration giữ `0064`; dry-run OK; manifest đăng ký đúng digest; 0 run đang chạy, 26 instance worker từ xa đã đăng ký | Output bước 1 Owner dán |
| 2026-12-30T09:21:30Z | Owner comment `/approve-production` trên #500 | GitHub API |
| 2026-12-30T10:44:25Z | Backup trước deploy (thời điểm theo tên file) | Output bước 3 |
| 2026-12-30T10:44:55Z | `operator=amin action=deploy result=OK`, không có migration | Output bước 3 |
| sau 10:44Z | D1–D5 OK: api/notifier/web/worker chạy, image 0.16.1, `policy_loaded version=1.0.4`, worker khởi động; health 200; gateway CSKH 404, worker-api 401; D5 `0064\|docs_drafts`; D4 3 worker từ xa heartbeat lại | Output bước 3 |
| 2026-12-30T13:55:03Z | Owner comment `/approve-uat` hợp lệ trên #500 | GitHub API |

Output bước 3 Owner dán bắt đầu từ phần cuối của release summary; các dòng trước đó Claude chưa thấy.

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `smoke_result` | PASS | Public smoke bị bỏ qua (KI-009) |
| Kiểm tra sau deploy D1–D5 | OK | Output bước 3 |
| UAT (5 ca, `RELEASE_MANIFEST.md` §6.5) | Owner comment `/approve-uat` (cùng digest) | Kết quả từng ca: `UNVERIFIED`, Owner chưa gửi |
| Gate lúc deploy (P6-08) | `manual` | Như các bản trước (giai đoạn 1) |

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | Không có | Theo release summary và D5 Owner dán |
| Backup trước deploy | `aidevteam-20261230T104425Z.dump`, sha256 `88d14f1220e79894585803c13206ec6c4b9cc6fce8d3745e7659f0184f644738` | Theo output bước 3; Claude không truy cập VPS |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261230T104407Z` | Theo output bước 3 |

## 6. Việc tiếp theo sau release

- Production đã nạp policy 1.0.4. Rollback về 0.16.0 sẽ quay lại policy 1.0.3.
- 26 instance worker từ xa đã đăng ký, 3 heartbeat sau deploy. `WORKER_INSTANCE_RETENTION_ENABLED` đang tắt.

## 7. Owner cần kiểm tra

- [ ] Kết quả từng ca trong 5 ca UAT.
- [ ] Xác nhận `APPROVAL_RECORD.md` và các giá trị `UNVERIFIED`.
- [ ] File backup trên VPS và bản sao ngoài VPS (KI-010).
