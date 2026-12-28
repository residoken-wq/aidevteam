# Release 0.15.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`**. File sinh tự động bằng `pnpm release:report` từ GitHub API và log Owner dán (log đã được lọc theo mẫu và escape), rồi Claude bổ sung từ output bước 1 và bước 3 Owner dán trong phiên ngày 28/12/2026.
> File này không chứa secret. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.15.0` |
| `target_sha` | `95822153a8feb09aacb0f20fcd0bf659274f341a` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:0af77cc514128277196bec3346102a5cd4c287565665559e1994d37cbf19bd99` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:91577146201bac5b442fb6789816dc5eb3267f9386e29b753752d81d41b0f522` |
| `pipeline_run_id` | `52265447135` (ci) · `52265447074` (build-image). Claude đối chiếu bằng GitHub API ngày 28/12: cả hai `completed / success` trên `9582215` |
| `release_manifest_digest` | `sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` (PR #458, head `558572a7b0fc093a61d7c6ca894358b380378005`) |
| Môi trường | production, lô khung `17:00` ngày 28/12/2026 (lô đầu tiên trong ngày). Deploy `2026-12-28T14:19:08Z`, tức 21:19 giờ VN. Policy 1.0.3 chỉ giới hạn deploy sớm (15 phút), không giới hạn deploy muộn |
| Bản trước (để rollback) | 0.14.0 `81e395edc7958abd17807af34528edb9db25519b` (`/etc/aidevteam/release-0.14.0.env`) |

## 2. Approval (nguồn: comment trên PR #458, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/458#issuecomment-8153090443 | `228839459` | `2026-12-28T14:13:21Z` | `RECORDED` (digest khớp `558572a`, chưa sửa) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/458#issuecomment-8153259926 | `228839459` | `2026-12-28T14:19:25Z` | `RECORDED` (digest khớp `558572a`, chưa sửa) |

## 3. Diễn biến

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| 2026-12-28T10:11Z | PR hồ sơ #458 merge vào `main` | GitHub API |
| 2026-12-28T14:13:21Z | Owner comment `/approve-production` trên #458 (gửi trước bước 1; digest khớp) | GitHub API |
| khoảng 14:15Z | Bước 1 `release-prepare.sh`: A1–A9 OK. Checksum `manifest.json` và `release.sh` khớp; cài `release.sh`, `release-prepare.sh`, `release-run.sh` mới; cờ đúng 3 (`CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED`); migration `0061` → `0062`; dry-run OK; manifest đăng ký đúng digest; 0 run `remote_coding` đang chạy, 24 instance worker từ xa đã đăng ký | Output bước 1 Owner dán |
| 2026-12-28T14:18:31Z | Backup trước migrate `aidevteam-20261228T141831Z.dump` (327779 byte) | Output bước 3 |
| khoảng 14:18:40Z | Migrate: áp `0062_support_evidence_connectors`, còn 0 pending | Output bước 3 |
| 2026-12-28T14:19:08Z | `operator=amin action=deploy result=OK`; smoke `api-live`, `api-ready`, `web-root` PASS | `--deploy-log`, `--smoke-log` |
| sau 14:19Z | D1–D5 OK: api/notifier/web/worker chạy, image 0.15.0, policy 1.0.3, worker khởi động; health 200; gateway CSKH 404, worker-api 401; D5 `0062|support_evidence_connectors`; D4 3 worker từ xa heartbeat lại | Output bước 3 Owner dán |
| 2026-12-28T14:19:25Z | Owner comment `/approve-uat` (17 giây sau khi deploy xong) | GitHub API |

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `api-live`, `api-ready`, `web-root` | PASS | — |
| Smoke `smoke_result` | PASS | Public smoke bị bỏ qua (KI-009) |
| Kiểm tra sau deploy D1–D5 | OK | Output bước 3 |
| UAT | Owner comment `/approve-uat` (cùng digest) | Comment gửi 17 giây sau khi deploy xong. Checklist UAT 10 ca (`docs/reports/UAT_015_AUTOMATION_COVERAGE.md` §3): `UNVERIFIED`, chưa có kết quả từng ca |
| Gate lúc deploy (P6-08) | `manual` | Như các bản trước (giai đoạn 1) |
| Cờ evidence connector | Tắt (A5 và bước `[3/8]` không liệt kê `SUPPORT_EVIDENCE_CONNECTORS_ENABLED`) | Theo D-2026-12-28-05 |

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | `0062_support_evidence_connectors` (chỉ thêm 2 bảng) | Theo release summary và D5 Owner dán |
| Backup trước migrate | `aidevteam-20261228T141831Z.dump`, sha256 `21511996f0efa2640f560a2456f080d7e88dbafc60e02f5150fd493a8c922a63`; retention xoá `aidevteam-20261221T071241Z.dump` | Theo output bước 3 Owner dán; Claude không truy cập VPS |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261228T141759Z` | Theo output bước 3 |

## 6. Việc tiếp theo sau release

- A9 báo **24 instance worker từ xa đã đăng ký** nhưng D4 chỉ có 3 worker heartbeat. Cần xem có phải bản ghi instance cũ tích lại không (không chặn release).
- Bài học 0.14.0 (gửi `/approve-uat` sau hậu kiểm) lặp lại: `/approve-uat` gửi 17 giây sau deploy, trước khi có kết quả checklist UAT.
- Các PR merge sau `9582215` (#448, #452, #455, #456, #459, #460 và các PR sau, gồm P8-06D #453, P8-06G #457 nếu đã merge) đi theo bản release tiếp theo.

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md` và các giá trị `UNVERIFIED`.
- [ ] Kết quả checklist UAT 10 ca trên production.
- [ ] Số instance worker từ xa (24 đăng ký, 3 heartbeat).
- [ ] Tình trạng file backup trên VPS và bản sao ngoài VPS (KI-010).
