# Release 0.6.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`**. Khung sinh bằng `pnpm release:report` (OPS-03, chỉ GET GitHub API). Claude điền từ output Owner dán trong phiên 14/12/2026.
> Claude **không** truy cập VPS. Mọi số liệu trên VPS lấy từ output Owner dán vào phiên.
> File này không chứa secret nào. `manifest.json` giữ nguyên, nên digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.6.0` |
| `target_sha` | `83df9e45c9fb3c8a410daaf7fb8131dbc3c55225` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:1326968bc5efb78030d3299fe9f525636cc7b65b50b5c08fdff36c80c64e5a06` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:8162c6116dcaf5f9f6e0de35ab14d8ce86abcba646d7ba4b4bc77175f6fda449` |
| `pipeline_run_id` | `49138604114` (ci) · `49138604311` (build-image): cả hai `success` trên `83df9e4` (Claude đối chiếu bằng `gh run view` 14/12) |
| `release_manifest_digest` | `sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec` (PR #232, head `1ee2c72`) |
| Môi trường | production (`aicenter.conix.cloud`, VPS `192.168.250.40`) |
| Khung train | **09:00 ngày 14/12/2026** (Owner chốt trong phiên) |
| Bản trước (để rollback) | 0.5, `f51c5de`, api `sha256:6e5848cc…`, web `sha256:681e05db…` |

## 2. Approval (nguồn: comment trên PR #232, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/232#issuecomment-7684659136 | `228839459` | `2026-12-14T01:33:23Z` | `RECORDED`: digest khớp `1ee2c72`, chưa sửa. Deploy lúc `01:46:50Z`, còn trong TTL 120 phút |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/232#issuecomment-7685589849 | `228839459` | `2026-12-14T02:29:26Z` | `RECORDED`: digest khớp, chưa sửa |

## 3. Diễn biến (giờ UTC; giờ VN = UTC + 7)

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| ~01:2x | A1: clone `main` tại `4e5c5fa` (= `83df9e4` + tài liệu PR #232) | Output Owner dán |
| ~01:2x | A2: cài `release.sh`, `collect-evidence.sh` mới; 3 cặp checksum khớp, `compose.yaml` không đổi | Output Owner dán |
| ~01:2x | A3–A6: release-env `root:root 600`; pull 2 image đúng digest; cờ `none set` (19 cờ, gồm 3 cờ `CODING_RUNNER_*`); migration `0043` | Output Owner dán |
| 01:29:20 | A7: dry-run `release.sh` đủ 8 bước, `DRY-RUN complete` | Output Owner dán |
| trước 01:33 | A8: đăng ký manifest, `digest=sha256:e93981bb… target_sha=83df9e4… created` | Output Owner dán |
| 01:33:23 | B1: `/approve-production` trên #232 | GitHub API |
| 01:33:49 | B2: Claude đối chiếu comment (ID, digest, chưa sửa, TTL tới 03:33Z) | GitHub API |
| 01:46:19 | Backup `aidevteam-20261214T014619Z.dump` | `release.sh` summary |
| 01:46:47–48 | api `policy_loaded version=1.0.3`; worker `worker started: … concurrency=1` | Log container (D1) |
| 01:46:50 | `action=deploy result=OK`; smoke PASS | `release.sh` summary |
| ~02:1x | D1–D4: kiểm sau deploy, đạt | Output Owner dán |
| 02:28:51 | E1: smoke domain công khai từ máy ngoài VPS | Output Owner dán |
| 02:29:26 | E3: `/approve-uat` trên #232 | GitHub API |

## 4. Smoke, kiểm sau deploy và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `api-live`, `api-ready`, `web-root` | PASS | Smoke domain công khai bỏ qua trên VPS (`--skip-public-smoke`), kiểm ở E1 |
| D1 container | PASS | `api`, `web`, `notifier`, `worker` đều `Up`, image 0.6; không có `worker failed`, không có `loop started` |
| D2 header `api` | PASS | `200`, đủ 5 header |
| D3 gateway | PASS | `404` |
| D3 Worker API | PASS | `POST /worker-api/v1/instances` → `404` (cờ tắt) |
| D4 migration | PASS | `0046` (`workers_remote_coding_type`) |
| E1 domain công khai | PASS | `307` → `/login` cùng domain; có HSTS, `X-Content-Type-Options`, CSP |
| E2 UAT | PASS | Owner báo "UAT đạt" trong phiên. Claude không có chi tiết từng mục (1–5) và ca âm `remote_coding` |
| E3 ký UAT | `RECORDED` | §2 |

## 5. Migration và backup

| Mục | Giá trị | Nguồn |
|---|---|---|
| Migration áp | `0044_support_ticket_severity_decisions`, `0045_support_tickets_closed_at`, `0046_workers_remote_coding_type` | `release.sh` summary; D4 xác nhận `0046` |
| Backup trước migrate | `aidevteam-20261214T014619Z.dump`, SHA-256 `8b592181ffcd3b7d0ac099274dc622ccd9a1cf8dcbea53bd7d1967b2576d8d3e` | `release.sh` summary |
| Bằng chứng | `/opt/aidevteam/evidence/20261214T014605Z` | `release.sh` |

## 6. Ghi nhận

- Mọi cờ D-6, `SUPPORT_RETENTION_ENABLED`, gateway vẫn **tắt**. Bật là quyết định riêng của Owner (`D6_ENABLEMENT.md`, D-2026-12-12-03).
- `release.sh` 0.6 chưa kiểm 3 cờ `CODING_RUNNER_*`; A5 kiểm tay, đều tắt. Sửa ở PR #233 (OPS-11), cài lại ở lần release sau.
- Không có sự cố, không rollback.

## 7. Owner cần kiểm tra

- [ ] Xác nhận các số liệu VPS ở §3–§5 khớp output đã dán.
- [ ] Nếu có, bổ sung chi tiết UAT từng mục (đặc biệt ca âm dispatch tới `remote_coding`) và xác nhận worker `Test remote` (nếu có tạo) đã được lưu trữ.
- [ ] Xác nhận `APPROVAL_RECORD.md`.
