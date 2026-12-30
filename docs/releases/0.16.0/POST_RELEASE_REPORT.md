# Release 0.16.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · File sinh bằng `pnpm release:report` từ GitHub API và log Owner dán, rồi Claude bổ sung từ output bước 1 và bước 3 Owner dán trong phiên ngày 30/12/2026.
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.16.0` |
| `target_sha` | `c790a9b6b0f7976423d6d57c712283f065e46d1c` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:30ae713bb4be0c6f657f53b9a4cbb495480fc601f15874868e930584023ed4b2` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:163e88f50f1fa778a081b2d8ec94726c497e0170793aa58bc44eda08541c5a88` |
| `pipeline_run_id` | `52500392717` (ci) · `52500392889` (build-image). Claude đối chiếu bằng GitHub API ngày 30/12: cả hai `completed / success` trên `c790a9b` |
| `release_manifest_digest` | `sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64` (PR #483, head `18c0c89688951c7adc931f7301b872aeb1b995b5`) |
| Môi trường | production, lô khung `09:00` ngày 30/12/2026. Deploy `2026-12-30T01:47:36Z`, tức 08:47 giờ VN, trong giới hạn sớm 15 phút của policy 1.0.3 |
| Bản trước (để rollback) | 0.15.0 `95822153a8feb09aacb0f20fcd0bf659274f341a` (`/etc/aidevteam/release-0.15.0.env`) |

## 2. Approval (nguồn: comment trên PR #483, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/483#issuecomment-8206040262 | `228839459` | `2026-12-30T01:24:57Z` | `RECORDED` (digest khớp `18c0c89`, chưa sửa) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/483#issuecomment-8206794054 | `228839459` | `2026-12-30T02:00:45Z` | `RECORDED` (digest khớp `18c0c89`, chưa sửa) |

## 3. Diễn biến

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| 2026-12-29T11:05:46Z | PR hồ sơ #483 merge vào `main` | GitHub API |
| 2026-12-30, khoảng 01:01Z đến 01:25Z | Bước 1 `release-prepare.sh`: A1–A9 OK. Checksum khớp; cài `release.sh`, `release-prepare.sh`, `release-run.sh`; cờ đúng 3 (`CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED`); migration `0062` → `0064`; dry-run OK; manifest đăng ký đúng digest; 0 run đang chạy, 25 instance worker từ xa đã đăng ký | Output bước 1 Owner dán |
| 2026-12-30T01:24:57Z | Owner comment `/approve-production` trên #483 | GitHub API |
| 2026-12-30T01:46:59Z | Backup trước migrate (thời điểm theo tên file) | Output bước 3 |
| 2026-12-30T01:47:36Z | Áp `0063_assisted_runs`, `0064_docs_drafts`; `operator=amin action=deploy result=OK` | Output bước 3 |
| sau 01:47Z | D1–D5 OK: api/notifier/web/worker chạy, image 0.16.0, policy 1.0.3, worker khởi động; health 200; gateway CSKH 404, worker-api 401; D5 `0064\|docs_drafts`; D4 3 worker từ xa heartbeat lại | Output bước 3 |
| 2026-12-30T02:00:45Z | Owner comment `/approve-uat` (khoảng 13 phút sau deploy) | GitHub API |

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `smoke_result` | PASS | Public smoke bị bỏ qua (KI-009) |
| Kiểm tra sau deploy D1–D5 | OK | Output bước 3 |
| UAT | Owner comment `/approve-uat` (cùng digest) | Kết quả từng ca trong 8 ca (`docs/reports/UAT_016_AUTOMATION_COVERAGE.md`): `UNVERIFIED`, Owner chưa gửi |
| Gate lúc deploy (P6-08) | `manual` | Như các bản trước (giai đoạn 1) |

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | `0063_assisted_runs`, `0064_docs_drafts` | Theo release summary và D5 Owner dán |
| Backup trước migrate | `aidevteam-20261230T014659Z.dump`, sha256 `ac35da281a5af9c55c999128bc3a54ff026b5603b0e04974d7dcde709c8272b7` | Theo output bước 3; Claude không truy cập VPS |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261230T014639Z` | Theo output bước 3 |

## 6. Việc tiếp theo sau release

- Hạn chế đã biết của 0.16.0: assisted run đang mở có thể hiện "chưa xác nhận" trong số liệu lượt chạy và trang theo dõi agent (chỉ sai hiển thị). #486 đã sửa, có từ bản sau.
- Hồ sơ ghi `--not-before "2026-12-30 08:45"`. `release-run.sh` cho chạy sớm hơn mốc này 15 phút, nên giá trị đó mở từ 08:30 trong khi policy chỉ cho từ 08:45. Lần này deploy lúc 08:47 nên không vi phạm. Hồ sơ sau phải ghi đúng giờ khung (`09:00` hoặc `17:00`).
- 25 instance worker từ xa đã đăng ký, 3 heartbeat sau deploy. `WORKER_INSTANCE_RETENTION_ENABLED` đang tắt.
- Các PR code đi theo bản sau: #486, #487. PR kích hoạt policy 1.0.4 (#484) chờ Owner merge.

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md` và các giá trị `UNVERIFIED`.
- [ ] Kết quả từng ca trong 8 ca UAT.
- [ ] File backup trên VPS và bản sao ngoài VPS (KI-010).
