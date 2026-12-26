# Release 0.13.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp (dữ liệu log đã được lọc theo mẫu và escape).
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.13.0` |
| `target_sha` | `7611f45f93065c1d3666d4061e607499eef4e6a4` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698` |
| `pipeline_run_id` | `51877117242` (ci) · `51877117248` (build-image) |
| `release_manifest_digest` | `sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110` (PR #399, head `f554be1322ba8287367dbde7632154b8bb37c2f1`) |
| Môi trường | production (khung `09:00` ngày 26/12/2026, deploy `2026-12-26T02:27:20Z` = 09:27 giờ VN) |
| Bản trước (để rollback) | 0.12.0 `f48d7e076a93fe1bcd3c25892acd2a26e5d7690f` (`/etc/aidevteam/release-0.12.0.env`) |

## 2. Approval (nguồn: comment trên PR #399, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/399#issuecomment-8082328892 | `228839459` | `2026-12-26T02:20:49Z` | `RECORDED` (digest khớp `f554be1`, chưa sửa) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/399#issuecomment-8082457006 | `228839459` | `2026-12-26T02:28:09Z` | `RECORDED` (digest khớp `f554be1`, chưa sửa) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/399#issuecomment-8082553422 | `228839459` | `2026-12-26T02:33:38Z` | `RECORDED` (digest khớp `f554be1`, chưa sửa) |

## 3. Diễn biến (trích từ `--deploy-log` theo mẫu đã biết)

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| (trước 02:20Z) | Bước 1 `release-prepare.sh`: A1–A9 OK (checksum manifest + `release.sh`, cài script mới, 3 cờ, migration 0058 → 0061 dự kiến, manifest đăng ký, 0 run `remote_coding` đang chạy) | Output bước 1 do Owner dán |
| 2026-12-26T02:20:49Z | Owner comment `/approve-production` trên #399 | GitHub API |
| 2026-12-26T02:25:28Z | Backup trước migrate `aidevteam-20261226T022528Z.dump` | Release summary |
| 2026-12-26T02:27:20Z | `deploy_log_last: operator=amin action=deploy result=OK` | `--deploy-log` |
| sau 02:27Z | D1–D5 OK: api/notifier/web/worker chạy, image 0.13.0, policy 1.0.3; health 200; gateway CSKH 404, worker-api 401; DB ở `0061`; 3 worker remote heartbeat lại | Output bước 3 do Owner dán |
| 2026-12-26T02:28:09Z, 02:33:38Z | Owner comment `/approve-uat` (2 lần, cùng digest) | GitHub API |

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `smoke_result` | PASS | (public smoke skipped) |
| UAT | Owner comment `/approve-uat` (cùng digest) | Owner báo đã duyệt UAT trong phiên 26/12; checklist UAT chi tiết `UNVERIFIED` |
| Gate lúc deploy (P6-08) | `manual` | Như các bản trước (giai đoạn 1) |

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | `0059_provider_secrets`, `0060_webauthn_passkeys`, `0061_provider_usage_mode_google` | Theo release summary + D5 (`0061`) do Owner dán từ VPS |
| Backup trước migrate | `aidevteam-20261226T022528Z.dump`, sha256 `3bb9eda30b78927fb99050b7772207af6febcdb00157ad8abed7d350e3a9d7f5` | Theo release summary do Owner dán; Claude không truy cập VPS |

## 6. Việc tiếp theo sau release

- Tính năng mới đều fail closed khi deploy: KEK chưa cấu hình (đặt key → `503 secret_store_unavailable`), WebAuthn chưa cấu hình (`503 passkey_unavailable`), Gemini và `sdk_agent` tắt.
- **Phát hiện sau release:** `deploy/compose.yaml` chưa mount thư mục KEK vào container `api`/`worker`, nên chỉ sửa `app.env` thì chưa bật được `db:` secret store. Cần PR sửa `deploy/compose.yaml` (Owner duyệt) và một bản release sau.
- 1 agent test có `model = 'agy'`, không gắn provider account: run của agent này vẫn bị từ chối như trước (đã kiểm trước bước 1).

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md` và các giá trị `UNVERIFIED`.
- [ ] Xác nhận kết quả smoke/UAT và tình trạng backup trên VPS.
