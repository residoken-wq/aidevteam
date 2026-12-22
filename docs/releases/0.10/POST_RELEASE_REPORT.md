# Release 0.10.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ phần tóm tắt cuối bước 3 do Owner dán trong phiên 22/12/2026 và từ GitHub API.
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.10.0` |
| `target_sha` | `cb775a792a676cbc62a4172dc84064382022445c` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:90153ca06a78d35f9662617466e4de3025c5ea9bde1238c4bb18293fea271d1f` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:124091637f684b94bee40205a5a43b391cea13c15ed7507f5be311d85c57e4db` |
| `pipeline_run_id` | `50862231546` (ci) · `50862231281` (build-image) |
| `release_manifest_digest` | `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749` (PR #338) |
| Môi trường | production |
| Bản trước (để rollback) | 0.9.2 `9e70064`, release-env `/etc/aidevteam/release-0.9.2.env` |
| Khung train | `09:00` ngày 22/12/2026, lô thứ nhất trong ngày |
| Kết quả | **THÀNH CÔNG**: `STEP 3 DONE: 0.10.0 released, every post-deploy check OK` |

## 2. Approval (nguồn: comment trên PR #338, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/338#issuecomment-7933649116 | `228839459` | `2026-12-22T01:54:52Z` (08:54:52 giờ VN) | `RECORDED`: digest khớp, chưa sửa |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/338#issuecomment-7934135882 | `228839459` | `2026-12-22T02:16:33Z` (09:16:33 giờ VN) | `RECORDED`: digest khớp, chưa sửa |

Chi tiết: `APPROVAL_RECORD.md`.

## 3. Diễn biến (giờ VN)

| Thời điểm | Sự kiện |
|---|---|
| 21/12 ~01:30 | Claude mở PR #338 (hồ sơ 0.10.0 chốt ở `cb775a7`) |
| 22/12 05:54:36 | Owner merge #338 |
| ~07:20 | Claude đối chiếu lại SHA-256 `manifest.json` và `release.sh` trên `main` sau #339: khớp |
| trước 08:54 | Bước 1 (`release-prepare.sh`). Output không có trong hồ sơ: `UNVERIFIED` |
| 08:54:52 | Owner comment `/approve-production` |
| ~08:56 | Claude đối chiếu approval: khớp |
| 08:56–09:16 | Bước 3 (`release-run.sh`); D1–D5 OK. Giờ deploy cụ thể không có trong phần Owner dán: `UNVERIFIED` |
| 09:16:33 | Owner comment `/approve-uat` (UAT đạt) |

## 4. Kiểm tra sau deploy (output bước 3 do Owner dán)

| Mục | Kết quả |
|---|---|
| D1 service đang chạy | OK: `api`, `notifier`, `web`, `worker` |
| D1 image | OK: `images are 0.10.0` |
| D1 policy | OK: `policy_loaded version=1.0.3` (bản trong image, khung 09:00/14:00, xem §6-2) |
| D1 worker | OK: `worker started` |
| D2 health | OK: `200` |
| D3 gateway CSKH tắt / Worker API | OK: `404` / `401` |
| D5 migration | OK: `0050\|agent_runs_one_active_per_task` |
| D4 worker từ xa | OK: 1 worker gửi heartbeat sau deploy |
| Bước 1 A1–A9, `[1/8]`–`[8/8]`, smoke | Không có trong phần Owner dán: `UNVERIFIED` |
| UAT trên trình duyệt | **ĐẠT** (Owner xác nhận và comment `/approve-uat`). Danh sách ca theo `docs/releases/next/UAT_CHECKLIST.md` phần A, B8, B9; Claude không có danh sách ca đã chạy |

## 5. Migration và backup

| Mục | Giá trị |
|---|---|
| Migration áp | `0050_agent_runs_one_active_per_task` (D5 OK) |
| Backup trước migrate | Tên file, kích thước, sha256: `UNVERIFIED` (không có trong phần Owner dán) |
| Bằng chứng trên VPS | Thư mục `/opt/aidevteam/evidence/<thời điểm>/`: `UNVERIFIED` |

## 6. Ghi chú

1. Thứ tự đúng §5.0: hồ sơ merge → bước 1 → approval → Claude đối chiếu → bước 3.
2. #339 (khung 2 đổi 14:00 → 17:00, D-2026-12-22-01) merge **sau** khi build image 0.10.0, nên production đang dùng policy có khung 09:00/14:00. 17:00 chỉ có hiệu lực từ bản deploy kế tiếp.
3. Lệnh bước 1 trong hướng dẫn gửi Owner dùng `--not-before "2026-12-22 09:00"` (đúng mốc khung). `RELEASE_MANIFEST.md` ghi 08:45 là giờ sớm nhất được deploy.
4. Rollback (nếu cần): `deploy.sh --rollback` về image 0.9.2. **Không** chạy migrate down trên production. Image 0.9.2 vẫn chạy với index 0050, nhưng lần dispatch thứ hai của cùng task sẽ trả 500 thay vì 409 (chưa thử trên production: `UNVERIFIED`).

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md`.
- [ ] (Nếu muốn hồ sơ đầy đủ) dán output bước 1 và toàn bộ bước 3 để Claude điền giờ deploy, backup và smoke vào §3–§5.
