# Release 0.5.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`**. Khung sinh bằng `pnpm release:report` (OPS-03, chỉ GET GitHub API). Claude điền từ output Owner gửi trong phiên 12/12/2026.
> Claude **không** truy cập VPS. Mọi số liệu trên VPS lấy từ output Owner dán vào phiên.
> File này không chứa secret nào. `manifest.json` giữ nguyên, nên digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.5.0` |
| `target_sha` | `f51c5dece5eb3e1ab72b2224d718a10b825f4eb2` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:681e05db4b30b31bae77e14db1873f2c0981a3c4619bde25ca4bbf790fde486a` |
| `pipeline_run_id` | `48751585472` (ci) · `48751585391` (build-image) |
| `release_manifest_digest` | `sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f` (PR #209, head `186ca77`) |
| Môi trường | production (`aicenter.conix.cloud`, VPS `192.168.250.40`) |
| Khung train | **09:00 ngày 12/12/2026** (Owner đổi từ 14:00 trong phiên; xem `APPROVAL_RECORD.md` §2b) |
| Bản trước (để rollback) | 0.4, `2c96348`, api `sha256:fff02444…`, web `sha256:c3af543e…` |

## 2. Approval (nguồn: comment trên PR #209, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/209#issuecomment-7642567084 | `228839459` | `2026-12-12T02:39:43Z` | `RECORDED`: digest khớp `186ca77`, chưa sửa. Deploy lúc `02:42:08Z`, còn trong TTL 120 phút |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/209#issuecomment-7643114945 | `228839459` | `2026-12-12T03:10:33Z` | `RECORDED`: digest khớp, chưa sửa |

## 3. Diễn biến (giờ UTC; giờ VN = UTC + 7)

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| 11/12 | PR #209 merge (`df994db`). So với `f51c5de` chỉ thêm `docs/releases/0.5/**` | GitHub API |
| 12/12 `02:36:27Z` | A7 dry-run `release.sh --manual-approval --dry-run`: `result=OK`, `DRY-RUN complete` | Output Owner gửi |
| 12/12, trước B1 | A8 `admin release manifest create conix aidevteam`: `digest=sha256:57d8bf49…097f target_sha=f51c5de… created` | Output Owner gửi |
| 12/12, trước B1 | A9: không có run `QUEUED`/`RUNNING` (truy vấn trả rỗng) | Output Owner gửi |
| `02:39:43Z` | Owner comment `/approve-production` trên #209 | GitHub API |
| `02:40:05Z` | Claude đối chiếu comment: tác giả, digest, chưa sửa, TTL | GitHub API |
| `02:40:31Z` | Bắt đầu `release.sh` (thư mục bằng chứng `/opt/aidevteam/evidence/20261212T024031Z`) | Tên thư mục bằng chứng |
| `02:41:07Z` | Backup `aidevteam-20261212T024107Z.dump` | `summary.txt` |
| `02:42:06Z` | `worker started: instance=7349d18a-… concurrency=1` | Log worker |
| `02:42:08Z` | `action=deploy result=OK` | `summary.txt` |

## 4. Kiểm tra sau deploy, smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke nội bộ (`smoke.sh`) | PASS | Theo runbook, bỏ qua smoke domain công khai; domain kiểm ở E1 |
| D1: 4 service | ✅ `api`, `web`, `notifier`, `worker` đều `Up`, đúng digest | `docker compose ps` |
| D1: worker | ✅ có `worker started`, không có `loop started` (cờ GitHub/Claude tắt) | Log worker |
| D3: gateway hỗ trợ | ✅ `404` (tắt) | `curl` nội bộ |
| D4: migration | ✅ `0043|support_ticket_task_links` | `psql` |
| D1: `policy_loaded version=1.0.3`, `notifier idle` | UNVERIFIED | Owner chưa gửi output 2 lệnh log này |
| D2: header bảo mật api | UNVERIFIED | Owner chưa gửi |
| E1: domain công khai (HSTS, CSP) | ✅ `307` → `/login`; có `Strict-Transport-Security: max-age=63072000; preload`, `X-Content-Type-Options: nosniff`, CSP | Claude chạy `curl -sSI` (chỉ GET, không đăng nhập) từ máy điều phối, 12/12 sau `03:10Z`. Máy Windows của Owner không có `grep` |
| E2: UAT 7 mục | ✅ Đạt cả 7 mục | Owner báo trong phiên 12/12 và ký `/approve-uat` |

## 5. Migration và backup

| Mục | Giá trị | Nguồn |
|---|---|---|
| Migration áp | `0042_release_train_windows`, `0043_support_ticket_task_links` | `summary.txt`, `psql` |
| Backup trước migrate | `aidevteam-20261212T024107Z.dump`, sha256 `bf7fa7b4aab9aff2db442e32495ea596f30c2597bb0914435ec44938a9e98074` | `summary.txt` |

## 6. Ghi nhận và bài học

| # | Nội dung | Đề xuất |
|---|---|---|
| S-1 | Bài học S-2 của 0.4 **đã áp dụng**: manifest đăng ký vào `release_manifests` trước khi Owner comment (A8) | Giữ bước này trong mẫu runbook |
| S-2 | Lô chạy khung 09:00, không phải 14:00 như manifest ghi. Policy cho phép (chỉ cấm deploy sớm) và digest không đổi. Nhưng `RELEASE_MANIFEST.md` §1 không còn đúng giờ thực tế | Lần sau ghi "khung dự kiến" trong manifest và cho phép Owner đổi khung trong ngày mà không đổi digest. Ghi khung thật vào `APPROVAL_RECORD.md` |
| S-3 | Output dán vào phiên bị cắt mất đầu khối tóm tắt; phải lấy lại từ `summary.txt` | Bước C1 trong runbook nên in sẵn lệnh `cat` file `summary.txt` trong thư mục bằng chứng |
| S-5 | Owner chạy lệnh kiểm tra trên PowerShell, không có `grep` | Runbook ghi thêm biến thể PowerShell (`curl.exe -sSI … \| Select-String -Pattern …`) |
| S-4 | `collect-evidence.sh` chưa gom log `worker` (đã ghi ở manifest §10) | Task sau 0.5; đụng `deploy/**` nên cần Owner |

## 7. Owner cần kiểm tra

- [x] UAT 7 mục đạt, Owner đã ký `/approve-uat` (12/12 `03:10:33Z`). E1 đạt.
- [ ] Gửi output D1 (`policy_loaded`, `notifier idle`) và D2 (header bảo mật) để thay các ô `UNVERIFIED`.
- [ ] Xác nhận việc đổi lô sang khung 09:00 đã ghi đúng (`APPROVAL_RECORD.md` §2b).
- [ ] Xác nhận `APPROVAL_RECORD.md`. Chỉ còn trường "người vận hành ghi" là `UNVERIFIED`.
