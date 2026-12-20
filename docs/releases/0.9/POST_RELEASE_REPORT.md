# Release 0.9.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`**. Claude soạn từ output Owner dán trong phiên 20/12/2026 và GitHub API.
> Claude **không** truy cập VPS. Mọi số liệu trên VPS lấy từ output Owner dán vào phiên.
> File này không chứa secret nào. `manifest.json` giữ nguyên, nên digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.9.0` |
| `target_sha` | `03e2df3b263623d6fea23adca78c64547ae9574c` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1` |
| `pipeline_run_id` | `50563085301` (ci) · `50563085266` (build-image): cả hai `success` trên `03e2df3` |
| `release_manifest_digest` | `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867` (PR #277) |
| Môi trường | production (`<domain>`, VPS `192.168.250.40`) |
| Khung train | `14:00` ngày 20/12/2026 |
| Bản trước (để rollback) | 0.8, `7b7bdec`, api `sha256:aa334b45…`, web `sha256:047f665b…` |

## 2. Approval (nguồn: comment trên PR #277, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/277#issuecomment-7882132450 | `228839459` | `2026-12-20T06:48:08Z` | `RECORDED`: digest khớp, chưa sửa, deploy trong TTL |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/277#issuecomment-7882169700 | `228839459` | `2026-12-20T06:51:17Z` | `RECORDED`: digest khớp, chưa sửa. Phạm vi: mục chặn 1–6 (§4) |

## 3. Diễn biến (giờ UTC; giờ VN = UTC + 7)

Lần này Owner chạy 2 script gom bước do Claude soạn trong phiên (`/tmp/rel09-prep.sh` = A1–A9, `/tmp/rel09-release.sh` = C1 + D1–D5), thay cho runbook từng lệnh. Lệnh bên trong giống runbook.

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| 02:13 | PR #277 (hồ sơ 0.9) merge | GitHub |
| 05:48 | `main` = `0447a6c` (thêm #276, #278–#284, không đổi `deploy/` và `manifest.json`; checksum `release.sh` `5a149ee0…`, `manifest.json` `721acc27…` giữ nguyên) | GitHub, Claude kiểm |
| trước 06:48 | Bước 1 lần 1: dừng ở A1, `/tmp/aidevteam-src` cũ thuộc root, user vận hành không xoá được. Owner `sudo rm -rf` rồi chạy lại | Output Owner dán |
| trước 06:48 | Bước 1 lần 2: dừng ở A6, user vận hành không có `~/.pgpass`. Claude sửa script: truy vấn chạy bằng root với cấu hình DB trong release-env, `psql -w`. Chạy lại đạt A1–A9 (gồm `Manifest OK` ở dry-run, A8 đăng ký manifest) | Output Owner dán |
| 06:48:08 | `/approve-production` trên #277 | GitHub API |
| 06:48:43 | Bước 3: `release.sh` bắt đầu (thư mục bằng chứng `20261220T064843Z`) | `release.sh` summary |
| 06:49:00 | Backup trước migrate `aidevteam-20261220T064900Z.dump` | `release.sh` summary |
| 06:49:28 | api 0.9 khởi động: `policy_loaded version=1.0.3` | Log container (Owner dán) |
| 06:49:30 | `action=deploy result=OK`; smoke PASS (bỏ smoke domain công khai) | `release.sh` summary |
| 06:49–06:50 | D1–D5 | Output Owner dán |
| ~06:50 | Claude đối chiếu comment production (sau khi đã chạy): đạt | GitHub API |
| 06:51:17 | `/approve-uat` trên #277 | GitHub API |

## 4. Smoke, kiểm sau deploy và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Deploy `release.sh` | PASS | Summary: `gate: manual`, `manifest_version: 0.9.0`, `manifest_target_sha: 03e2df3…`, 2 image đúng manifest, `approval_ref` = comment `7882132450`, `deploy_log_last: 2026-12-20T06:49:30Z action=deploy result=OK`, `smoke_result: PASS (public smoke skipped)` |
| D1 container | PASS | `api`, `notifier`, `web`, `worker` running |
| D1 image | PASS | `IMAGE_API`/`IMAGE_WEB` trong `/opt/aidevteam/release.env` = 2 digest 0.9 |
| D1 policy | PASS | Script đọc 200 dòng log cuối nên báo FAIL nhầm; grep toàn bộ log: `06:49:28 [PolicyService] policy_loaded version=1.0.3` |
| D1 worker | PASS | `worker started`, không lỗi cấu hình |
| D2 `api` | PASS | `/health/ready` `200`. Script chỉ in FAIL khi thiếu header; không có dòng FAIL nào cho 5 header |
| D3 gateway | PASS | `404` |
| D3 Worker API | PASS | `401` |
| D4 worker từ xa | PASS | 3 worker có heartbeat mới sau deploy |
| D5 migration | PASS | `0047\|run_patch_proposals` |
| E1 domain công khai | PASS | Owner chạy `curl -sI https://<domain>/` từ máy Windows ngoài VPS (20/12): `HTTP/1.1 307`, có `X-Content-Type-Options: nosniff`, `Content-Security-Policy`, `Strict-Transport-Security: max-age=63072000; preload` |
| E2 UAT mục chặn 1–6 | PASS | Owner xác nhận |
| E2 UAT 33 ca chi tiết | **UNVERIFIED** (không chạy) | Owner quyết định 20/12 không chạy 33 ca cho 0.9.0. `UAT_CHECKLIST.md` không có kết quả |
| E3 ký UAT | `RECORDED` | §2 |

## 5. Migration và backup

| Mục | Giá trị | Nguồn |
|---|---|---|
| Migration áp | `0047_run_patch_proposals` (D5 = `0047\|run_patch_proposals`) | Output Owner dán |
| Backup trước migrate | `aidevteam-20261220T064900Z.dump`, SHA-256 `38ac943fc8137f08a7aaf26c2757a42030f2c9aa250624a7cee1d4c3d0ec1f52` | `release.sh` summary |
| Bằng chứng | `/opt/aidevteam/evidence/20261220T064843Z/summary.txt` | `release.sh` |

## 6. Ghi nhận

- **Đính chính `RELEASE_MANIFEST.md` §2 (dòng #268):** câu "API đã chặn bằng 422 `contract_not_approved` từ 0.8" chưa chính xác. Từ 0.8 đến 0.9.0, việc chặn nằm ở **Worker API lúc agent nhận việc**, chưa nằm ở API giao việc. Chặn ngay ở bước giao việc (dispatch + retry) do #280 (FIX-04) làm, sẽ có trong 0.9.1. Không sửa `RELEASE_MANIFEST.md` để giữ nguyên hồ sơ đã duyệt; digest không đổi.
- **Script gom bước (dùng lần đầu):** 3 lỗi thực địa, không ảnh hưởng production:
  - clone cũ thuộc root (A1);
  - user vận hành không có `.pgpass` (A6);
  - kiểm `policy_loaded` chỉ đọc 200 dòng log cuối (D1): báo FAIL nhầm, grep toàn bộ log cho thấy policy 1.0.3 đã nạp.
  Cả 3 được đưa vào công cụ chính thức OPS-15 (`deploy/release-prepare.sh`, `deploy/release-run.sh`) cho 0.9.1.
- **Thứ tự B2:** bước release chạy trước khi Claude đối chiếu comment production. Kết quả đối chiếu sau vẫn đạt. Lần sau gửi link trước khi chạy bước 3.
- **UAT một phần:** chỉ mục chặn 1–6. 33 ca chi tiết của tính năng mới chưa kiểm. Rủi ro: lỗi ở tính năng mới (patch đề xuất, tab Hợp đồng, mẫu task, đồng bộ repo, bản nháp phản hồi ticket) chưa được phát hiện trên production.
- Cờ đang bật giữ nguyên: `CLAUDE_MANAGER_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`.
- Không rollback.

## 7. Owner cần kiểm tra

- [x] E1 từ máy ngoài VPS: PASS (§4).
- [x] 33 ca `UAT-09-01…33`: Owner quyết định không chạy (20/12). Rủi ro ở §6 vẫn còn.
- [ ] Xác nhận `APPROVAL_RECORD.md`, gồm §3 phạm vi UAT.
