# Release 0.14.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`**. File sinh tự động bằng `pnpm release:report` từ GitHub API và log Owner dán (log đã được lọc theo mẫu và escape), rồi Claude bổ sung từ output bước 1–3, bước D–E Owner dán trong phiên ngày 27–28/12/2026.
> File này không chứa secret. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.14.0`, thay thế 0.13.1 (#407, chưa từng deploy) |
| `target_sha` | `81e395edc7958abd17807af34528edb9db25519b` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:6ee808f624d06de46943382c170579b9119f1266d8e0e0c4bbcc1b4849a450d9` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:7848389bf4d5c914383439bf1bcba90585067300c44816d88fc171cd2a30e594` |
| `pipeline_run_id` | `52055188620` (ci) · `52055188305` (build-image). Claude đối chiếu bằng GitHub API ngày 28/12: cả hai `completed / success` trên `81e395e` |
| `release_manifest_digest` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` (PR #421, head `4dd404465ab7e766e64d4f4aa9a7d41c5cbb25d9`) |
| Môi trường | production, khung `17:00` ngày 27/12/2026. Deploy `2026-12-27T10:04:16Z`, tức 17:04 giờ VN |
| Bản trước (để rollback) | 0.13.0 `7611f45f93065c1d3666d4061e607499eef4e6a4` (`/etc/aidevteam/release-0.13.0.env`) |

## 2. Approval (nguồn: comment trên PR #421, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/421#issuecomment-8117527796 | `228839459` | `2026-12-27T10:01:09Z` | `RECORDED` (digest khớp `4dd4044`, chưa sửa) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/421#issuecomment-8117589606 | `228839459` | `2026-12-27T10:04:29Z` | `RECORDED` (digest khớp `4dd4044`, chưa sửa) |

## 3. Diễn biến

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| (trước 10:01Z) | Kiểm tra trước bước 1: `host.env` có dòng `PROVIDER_SECRET_KEK_HOST_DIR` (`1`); thư mục KEK `1000:1000 500`, file `1000:1000 400` | Output Owner dán |
| (trước 10:01Z) | Bước 1 `release-prepare.sh`: A1–A9 OK. Checksum `manifest.json` và `release.sh` khớp; `compose.yaml` cài mới, bản cũ giữ ở `compose.yaml.before-0.14.0`; 3 cờ đúng; migration `0061` giữ nguyên; dry-run OK; manifest đăng ký đúng digest; 0 run `remote_coding` đang chạy | Output bước 1 Owner dán |
| 2026-12-27T10:01:09Z | Owner comment `/approve-production` trên #421 | GitHub API |
| 2026-12-27T10:03:40Z | Backup trước deploy `aidevteam-20261227T100340Z.dump` | Release summary |
| 2026-12-27T10:04:16Z | `deploy_log_last: operator=amin action=deploy result=OK` | `--deploy-log` |
| sau 10:04Z | D1–D5 OK: api/notifier/web/worker chạy, image 0.14.0, policy 1.0.3; health 200; gateway CSKH 404, worker-api 401; DB ở `0061`; 3 worker từ xa heartbeat lại | Output bước 3 Owner dán |
| 2026-12-27T10:04:29Z | Owner comment `/approve-uat` | GitHub API |
| khoảng 10:10Z | Kiểm tra mount: `/run/secrets/kek` trong container `api` có `aidev-kek-v1`. Bước D: thêm `PROVIDER_SECRET_KEK_DIR`, `PROVIDER_SECRET_KEK_CURRENT` vào `app.env`, recreate `api` và `worker`; log khởi động có `policy_loaded version=1.0.3`, route `PUT/DELETE …/secret` được map, không có lỗi KEK | Output Owner dán |
| 28/12/2026 | Bước E: provider account `anthropic` của org pilot ở chế độ API, đã có key; UI chỉ hiện hint đã che | Ảnh chụp Owner gửi (Claude không xem giá trị key) |

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `smoke_result` | PASS | Public smoke bị bỏ qua |
| UAT | Owner comment `/approve-uat` (cùng digest) | Comment gửi 13 giây sau khi deploy xong, trước bước D–E. **Owner xác nhận trong phiên ngày 28/12/2026: UAT đạt sau bước D–E.** Checklist UAT chi tiết: `UNVERIFIED` |
| Gate lúc deploy (P6-08) | `manual` | Như các bản trước (giai đoạn 1) |
| `curl /health/ready` sau bước D | `UNVERIFIED` | Owner chưa dán kết quả; log khởi động không có lỗi |

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | Không có (`migrations_run: none (0 pending)`); schema ở `0061_provider_usage_mode_google` | Theo release summary và D5 Owner dán |
| Backup trước deploy | `aidevteam-20261227T100340Z.dump`, sha256 `0d08578d9225a16c00996f9e47fbb6890b7043f37b9768cd2956c20dc59df7e9` | Theo release summary Owner dán; Claude không truy cập VPS |

## 6. Việc tiếp theo sau release

- Store `db:` cho provider secret **đã bật** (bước D) và đã có key đầu tiên (bước E). Đây là điều kiện G2-3 của Gate G2 (`docs/operations/MO11_E2E_RUNBOOK.md` §6).
- Trên VPS, lệnh `docker compose … --env-file /opt/aidevteam/release.env` cần `sudo` vì `release.env` chỉ root đọc được. Runbook KEK và §6.4 của hồ sơ nên ghi rõ điều này.
- Các thay đổi merge sau `81e395e` (#422, #423, #425, #427, #428 và các PR sau) đi theo bản release tiếp theo.
- §6.1 trong hồ sơ 0.13.1 hiển thị sai (đã gắn banner "ĐÃ THAY THẾ"); hồ sơ 0.14.0 đã sửa.

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md` và các giá trị `UNVERIFIED`.
- [x] Xác nhận UAT sau bước D–E: Owner xác nhận trong phiên ngày 28/12/2026.
- [ ] Kết quả `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/health/ready` trên VPS.
- [ ] Tình trạng file backup trên VPS và bản sao ngoài VPS.
