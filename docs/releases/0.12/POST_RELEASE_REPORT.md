# Release 0.12.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ output bước 0b, bước 1, bước 3 và lệnh kiểm tra sau deploy do Owner dán trong phiên 25/12/2026, và từ GitHub API.
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.12.0` |
| `target_sha` | `f48d7e076a93fe1bcd3c25892acd2a26e5d7690f` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:5772dfd98a3c7e42233826ebb7b44837e9b5bd0e6e6f352862542807825c9313` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:8d5b565c90ee676294aaeb57343ba16d45a08200dc2e8010695001f3b1f14dbf` |
| `pipeline_run_id` | `51709187094` (ci) · `51709187116` (build-image) |
| `release_manifest_digest` | `sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e` (PR #380) |
| Môi trường | production |
| Bản trước (để rollback) | 0.11.0 `ae2352c`, release-env `/etc/aidevteam/release-0.11.0.env` |
| Khung train | `09:00` ngày 25/12/2026, lô thứ nhất trong ngày; deploy thực tế 10:47 (xem §6-1) |
| Kết quả | **THÀNH CÔNG**. `release-run.sh` báo `STEP 3 DONE WITH 1 FAILED CHECK(S)`; mục FAIL (D1 policy) là lỗi của chính phép kiểm, đã xác minh policy nạp đúng (§4, §6-2) |

## 2. Approval (nguồn: comment trên PR #380, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/380#issuecomment-8054921046 | `228839459` | `2026-12-25T03:40:19Z` (10:40:19 giờ VN) | `RECORDED`: digest khớp, chưa sửa |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/380#issuecomment-8055765045 | `228839459` | `2026-12-25T04:21:31Z` (11:21:31 giờ VN) | `RECORDED`: digest khớp, chưa sửa |

Chi tiết: `APPROVAL_RECORD.md`. Gate chạy chế độ `manual` (giai đoạn 1, như các bản trước).

## 3. Diễn biến (giờ VN)

| Thời điểm | Sự kiện |
|---|---|
| ~10:20 | Claude mở PR #380 (hồ sơ 0.12.0) trên `f48d7e0`; CI + build-image xanh |
| trước 10:40 | Owner merge #380; bước 1 (`release-prepare.sh`): A1–A9 OK (nguồn `main=4e27ed3`) |
| 10:40:19 | Owner comment `/approve-production` |
| ~10:40 | Claude đối chiếu approval: khớp |
| trước bước 3 | Owner chạy kiểm dữ liệu §6.1 của hồ sơ: 2 truy vấn = `0`; `SDK_AGENT_ENABLED` không có trong `app.env` (đếm = `0`) |
| 10:46:45 | Backup trước migrate (`aidevteam-20261225T034644Z.dump`) |
| 10:46:55 → 10:47:22 | Migrate 0057, 0058; deploy xong (`action=deploy result=OK`); smoke PASS |
| sau 10:47 | D2–D5 OK; D1 báo FAIL `no policy_loaded line in api log` |
| ~11:00 | Owner chạy kiểm tra chỉ đọc theo đề nghị của Claude: `policy_loaded version=1.0.3` có trong log; 0 dòng lỗi policy; log api 212 dòng; proxy LLM `404` |
| 11:21:31 | Owner comment `/approve-uat` (UAT đạt) |

## 4. Kiểm tra (output do Owner dán)

### Bước 1

| Mục | Kết quả |
|---|---|
| A1 | OK: checksum `manifest.json` + `release.sh`; `release_version=0.12.0`, đúng `target_sha`, 2 migration |
| A2 | OK: script deploy khác khớp repo |
| A3 | OK: `/etc/aidevteam/release-0.12.0.env` |
| A4 | OK: pull 2 image |
| A5 | OK: `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` |
| A6 | OK: hiện tại `0056`, mong đợi sau release `0058` |
| A7 | OK: dry-run |
| A8 | OK: manifest đăng ký, digest khớp |
| A9 | OK: 0 lượt `remote_coding` đang chạy; 19 worker từ xa đã đăng ký |

### Bước 3

| Mục | Kết quả |
|---|---|
| `[3/8]` cờ đang bật | `CLAUDE_MANAGER_ENABLED WORKER_API_ENABLED WORKER_API_CODING_ENABLED` (đúng bước 1; operator gõ `yes`) |
| D1 service đang chạy | OK: `api`, `notifier`, `web`, `worker` |
| D1 image | OK: `images are 0.12.0` |
| D1 policy | Script báo **FAIL** (`no policy_loaded line in api log`). Kiểm lại toàn bộ log: `policy_loaded version=1.0.3` có mặt; 0 dòng lỗi policy. Kết luận: **OK**, lỗi ở phép kiểm (§6-2) |
| D1 worker | OK: `worker started` |
| D2 health | OK: `200` |
| D3 gateway CSKH tắt / Worker API | OK: `404` / `401` |
| D5 migration | OK: `0058\|run_tool_approvals_events` |
| D4 worker từ xa | OK: 3 worker gửi heartbeat sau deploy |
| Smoke | `PASS` api-live, api-ready, web-root (bỏ smoke công khai bằng `--skip-public-smoke`) |
| Proxy LLM (`sdk_agent`) | OK: `POST /llm-proxy/v1/messages` → `404` (cờ tắt) |
| UAT trên trình duyệt | **ĐẠT** (Owner comment `/approve-uat`). Claude không có danh sách ca đã chạy |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261225T034427Z/summary.txt` |

## 5. Migration và backup

| Mục | Giá trị |
|---|---|
| Migration áp | `0057_sdk_agent_llm_proxy`, `0058_run_tool_approvals_events` (D5 OK) |
| Backup trước migrate | `aidevteam-20261225T034644Z.dump`, 294711 byte, sha256 `6561b9d755a327ee906371aa2865aa87cfe2969f7911483afb50388b0d08f099` |
| Retention backup | Xoá `aidevteam-20261219T054017Z.dump` (theo chính sách giữ bản sao của `backup.sh`) |

## 6. Ghi chú

1. Deploy lúc 10:47, muộn hơn mốc khung 09:00. Policy 1.0.3 chỉ cấm deploy sớm hơn mốc khung quá 15 phút, không giới hạn deploy muộn; đây là lô duy nhất của khung 09:00 ngày 25/12. Khung 17:00 ngày 25/12 chưa dùng.
2. **D1 policy báo sai:** `release-run.sh` chỉ đọc `docker compose logs --tail=200 api`. Dòng `policy_loaded` được ghi một lần lúc api khởi động; tới lúc kiểm, log api đã có 212 dòng nên dòng này nằm ngoài 200 dòng cuối. Cần sửa phép kiểm để đọc toàn bộ log của container hiện tại (task riêng, chạm `deploy/`, Owner duyệt).
3. Cờ `SDK_AGENT_ENABLED` chưa có trong danh sách cờ mà `release-prepare.sh` (A5) và `release.sh` (`[3/8]`) kiểm; lần này kiểm bằng tay (đếm = `0`). Bổ sung vào script là task riêng.
4. Tính năng `sdk_agent` (proxy LLM, duyệt tool) đã có trong bản này nhưng **tắt**; bật cần Owner duyệt riêng (ADR-013 §2.1).
5. Rollback (nếu cần): `deploy.sh --rollback` về image 0.11.0. **Không** chạy migrate down. Bản 0.11.0 trên schema 0058 chưa thử: `UNVERIFIED`.

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md`.
- [ ] Duyệt việc tạo task sửa phép kiểm D1 và bổ sung cờ `SDK_AGENT_ENABLED` vào danh sách kiểm (§6-2, §6-3).
