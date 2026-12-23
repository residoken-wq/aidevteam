# Release 0.11.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ output bước 1 và bước 3 do Owner dán trong phiên 23/12/2026 và từ GitHub API.
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.11.0` |
| `target_sha` | `ae2352ce99cf3785d034423a4377f620badfb15e` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:5b050d334753ca1ff0deed258a47bb429d7755fa2f31df6f0b21f56d78db3e18` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:5b538116b51688afc67cbd1f0b13b37df32062ee62edb6bc3dac715e9f8a3b19` |
| `pipeline_run_id` | `51225147203` (ci) · `51225147230` (build-image) |
| `release_manifest_digest` | `sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57` (PR #362) |
| Môi trường | production |
| Bản trước (để rollback) | 0.10.0 `cb775a7`, release-env `/etc/aidevteam/release-0.10.0.env` |
| Khung train | `09:00` ngày 23/12/2026, lô thứ nhất trong ngày; deploy thực tế 13:55 (xem §6-1) |
| Kết quả | **THÀNH CÔNG**: `STEP 3 DONE: 0.11.0 released, every post-deploy check OK` |

## 2. Approval (nguồn: comment trên PR #362, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/362#issuecomment-7982943830 | `228839459` | `2026-12-23T06:54:16Z` (13:54:16 giờ VN) | `RECORDED`: digest khớp, chưa sửa |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/362#issuecomment-7984260262 | `228839459` | `2026-12-23T07:43:47Z` (14:43:47 giờ VN) | `RECORDED`: digest khớp, chưa sửa |

Chi tiết: `APPROVAL_RECORD.md`. Gate chạy chế độ `manual` (giai đoạn 1, như các bản trước).

## 3. Diễn biến (giờ VN)

| Thời điểm | Sự kiện |
|---|---|
| ~09:00 | Claude merge #354 (MO-10) và #358 (checklist deploy) theo yêu cầu Owner; CI + build-image xanh trên `ae2352c` |
| ~09:25 | Claude mở PR #362 (hồ sơ 0.11.0) |
| trước 13:30 | Owner merge #362 (`297d292`); Claude đối chiếu SHA-256 `manifest.json` và `release.sh` trên `main`: khớp |
| trước bước 1 | Owner chạy kiểm dữ liệu §6.1 của hồ sơ: `secret_ref` trùng = 0; 5 phép kiểm `MO-08_PREDEPLOY_CHECK.sql` = 0 (phép thứ 6 bỏ qua, xem §6-3) |
| trước bước 1 | Owner thêm `GITHUB_APP_INSTALLATION_ORG`, `DEFAULT_BUDGET_ORG`, `WORKER_API_LEGACY_TOKEN_ORG` vào `app.env` |
| trước 13:54 | Bước 1 (`release-prepare.sh`): A1–A9 OK |
| 13:54:16 | Owner comment `/approve-production` |
| ~13:54 | Claude đối chiếu approval: khớp |
| 13:55:11 | Backup trước migrate (`aidevteam-20261223T065511Z.dump`) |
| 13:55:42 | Deploy xong (`deploy_log_last … action=deploy result=OK`); D1–D5 OK |
| 14:43:47 | Owner comment `/approve-uat` (UAT đạt) |

## 4. Kiểm tra (output do Owner dán)

### Bước 1

| Mục | Kết quả |
|---|---|
| A1 | OK: checksum `manifest.json` + `release.sh`; `release_version=0.11.0`, đúng `target_sha`, 6 migration |
| A2 | OK: script deploy khác khớp repo |
| A3 | OK: `/etc/aidevteam/release-0.11.0.env` |
| A4 | OK: pull 2 image |
| A5 | OK: `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` |
| A6 | OK: hiện tại `0050`, mong đợi sau release `0056` |
| A7 | OK: dry-run |
| A8 | OK: manifest đăng ký, digest khớp |
| A9 | OK: 0 lượt `remote_coding` đang chạy; 13 worker từ xa đã đăng ký |

### Bước 3

| Mục | Kết quả |
|---|---|
| D1 service đang chạy | OK: `api`, `notifier`, `web`, `worker` |
| D1 image | OK: `images are 0.11.0` |
| D1 policy | OK: `policy_loaded version=1.0.3` (khung 09:00/17:00) |
| D1 worker | OK: `worker started` |
| D2 health | OK: `200` |
| D3 gateway CSKH tắt / Worker API | OK: `404` / `401` |
| D5 migration | OK: `0056\|org_timezone` |
| D4 worker từ xa | OK: 3 worker gửi heartbeat sau deploy (token chung chạy được qua `WORKER_API_LEGACY_TOKEN_ORG`) |
| Smoke | `PASS` (bỏ smoke công khai bằng `--skip-public-smoke`) |
| UAT trên trình duyệt | **ĐẠT** (Owner comment `/approve-uat`). Claude không có danh sách ca đã chạy |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261223T065451Z/summary.txt` |

## 5. Migration và backup

| Mục | Giá trị |
|---|---|
| Migration áp | `0051_runner_credentials`, `0052_org_budgets`, `0053_org_github_installations`, `0054_provider_secret_ref_nullable`, `0055_org_composite_fks`, `0056_org_timezone` (D5 OK) |
| Backup trước migrate | `aidevteam-20261223T065511Z.dump`, sha256 `2095f6042b40eb603a213b8373f48a767dcae22785f1480ee4c6f8c77ddc98bd` |

## 6. Ghi chú

1. Approval production tới lúc 13:54, muộn hơn mốc khung 09:00. Policy 1.0.3 chỉ cấm deploy sớm hơn mốc khung 15 phút (`early_deploy_tolerance_minutes`), không giới hạn deploy muộn; lô này là lô duy nhất của khung 09:00. Khung 17:00 ngày 23/12 chưa dùng.
2. Lệnh bước 1 dùng `--not-before "2026-12-23 08:45"` (giờ sớm nhất được deploy), khác 0.10.0 dùng đúng mốc khung.
3. `docs/operations/MO-08_PREDEPLOY_CHECK.sql` có phép kiểm thứ 6 (`worker_instances.runner_credential_id`) tham chiếu cột do migration `0051` tạo, nên lỗi khi chạy trước `0051`. Trước `0051` phép kiểm này luôn bằng 0. Owner chạy 5 phép đầu; file được sửa trong PR này.
4. Việc sau deploy theo §6.4 hồ sơ (`github installation add`, `budget org list`, `org timezone show`): Claude chưa nhận output: `UNVERIFIED`.
5. Rollback (nếu cần): `deploy.sh --rollback` về image 0.10.0. **Không** chạy migrate down. Bản 0.10.0 trên schema 0056 chưa thử: `UNVERIFIED`.

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md`.
- [ ] Gửi output các lệnh sau deploy (§6-4) nếu muốn đóng mục `UNVERIFIED`.
