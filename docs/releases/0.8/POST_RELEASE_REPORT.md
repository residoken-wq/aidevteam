# Release 0.8.0: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`**. Claude soạn từ output Owner dán trong phiên 19/12/2026 và GitHub API.
> Claude **không** truy cập VPS. Mọi số liệu trên VPS lấy từ output Owner dán vào phiên.
> File này không chứa secret nào. `manifest.json` giữ nguyên, nên digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.8.0` (thay 0.7, 0.7 không deploy) |
| `target_sha` | `7b7bdec441e681f1f61ce010728609582e5c1dff` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:047f665bb359ba7a2f5055a450a516a6de734c1c5a23473920b3587b70593d99` |
| `pipeline_run_id` | `50255198134` (ci) · `50255198061` (build-image): cả hai `success` trên `7b7bdec` |
| `release_manifest_digest` | `sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843` (PR #255) |
| Môi trường | production (`<domain>`, VPS `192.168.250.40`) |
| Khung train | **09:00 ngày 19/12/2026, deploy trễ** theo quyết định Owner trong phiên. Đề xuất ghi D-2026-12-19-01 (PR #256) |
| Bản trước (để rollback) | 0.6, `83df9e4`, api `sha256:1326968b…`, web `sha256:8162c611…` |

## 2. Approval (nguồn: comment trên PR #255, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/255#issuecomment-7861680184 | `228839459` | `2026-12-19T05:36:08Z` | `RECORDED`: digest khớp, chưa sửa. Deploy 0.8 lúc ~`05:49Z`, trong TTL (tới `07:36Z`) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/255#issuecomment-7861958537 | `228839459` | `2026-12-19T05:58:19Z` | `RECORDED`: digest khớp, chưa sửa |

## 3. Diễn biến (giờ UTC; giờ VN = UTC + 7)

| Thời điểm | Sự kiện | Nguồn |
|---|---|---|
| 03:21 | PR #255 (hồ sơ 0.8) merge; `main` = `0c4e0cd` | GitHub |
| trước 05:36 | A1–A8: clone `main`, checksum script, release-env 0.8, dry-run với `release-0.8.env` | `history` Owner dán |
| 05:36:08 | B1: `/approve-production` trên #255 | GitHub API |
| trước 05:40 | C1 lần 0: `--approval-ref` vẫn là chữ giữ chỗ, `release.sh` từ chối ở bước kiểm tham số | `history` Owner dán |
| 05:40:17–05:41:07 | C1 lần 1: **nhầm `release-0.6.env`**, deploy lại 0.6, `result=OK` | `release.sh` summary |
| ~05:45 | Claude đối chiếu B2 (đạt) và phát hiện image trong summary là 0.6; Owner xác nhận `release-0.8.env` đúng, `history` cho thấy nhầm file | Phiên |
| 05:48:11 | C1 lần 2 với `release-0.8.env`: `deploy.log` ghi approval `…#issuecomment-7861680184` và 2 image 0.8 | `deploy.log` Owner dán |
| 05:49:12 | `action=deploy result=OK` | `deploy.log` Owner dán |
| 05:49:08–09 | api `policy_loaded version=1.0.3`; worker `worker started: … concurrency=1` | Log container (D1) |
| ~05:5x | D1–D3, E1 | Output Owner dán |
| 05:57 | D4: heartbeat `remote:soc-1` cách 26 giây; `soc-1` Online trên giao diện | Output Owner dán |
| 05:58:19 | E3: `/approve-uat` trên #255 | GitHub API |

## 4. Smoke, kiểm sau deploy và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Deploy `release.sh` lần 2 | PASS | `deploy.log` `05:49:12Z result=OK`. `deploy.sh` chỉ ghi `OK` sau khi health check qua; smoke chi tiết nằm trong thư mục bằng chứng |
| D1 container | PASS | `api`, `web`, `notifier`, `worker` `Up`, image 0.8; `policy_loaded version=1.0.3`; `worker started`, không lỗi |
| D2 header `api` | PASS | `200`, đủ 5 header |
| D3 gateway | PASS | `404` |
| D3 Worker API | PASS | `POST /worker-api/v1/instances` → `401` (bật theo nấc 1, thiếu token) |
| D4 worker từ xa | PASS | `worker_instances`: `remote:soc-1` heartbeat cách 26 giây; giao diện hiện Online |
| E1 domain công khai | PASS | `307`; có HSTS, `X-Content-Type-Options`, CSP |
| E2 UAT | PASS | Owner báo "UAT đạt" trong phiên. Claude không có chi tiết từng mục (1–7) |
| E3 ký UAT | `RECORDED` | §2 |

## 5. Migration và backup

| Mục | Giá trị | Nguồn |
|---|---|---|
| Migration áp | Không có (schema giữ `0046`) | Manifest; `release.sh` lần 1 `none (0 pending)` |
| Backup lần 1 (nhầm file) | `aidevteam-20261219T054017Z.dump`, SHA-256 `c0a850f475f812d5fa8d2f066bd9b8ab4556df56093a498145144b7eca95bad4` | `release.sh` summary |
| Backup lần 2 (deploy 0.8) | `CHƯA CÓ` (tên file + SHA-256 nằm trong summary lần 2, chưa dán). Backup lần 1 lúc 05:40Z là bản trước deploy 0.8 gần nhất, không có migration ở giữa | `release.sh` |
| Bằng chứng | Lần 1: `/opt/aidevteam/evidence/20261219T053743Z`; lần 2: `/opt/aidevteam/evidence/20261219T054648Z` | `release.sh` |

## 6. Ghi nhận

- **Chạy nhầm file release-env** (chi tiết `APPROVAL_RECORD.md` §3). Không ảnh hưởng người dùng: lần 1 chỉ khởi động lại bản 0.6. Phát hiện nhờ Claude so image trong summary với manifest.
- Đề xuất:
  - `release.sh --manual-approval` đối chiếu `API_IMAGE`/`WEB_IMAGE` với `manifest.json` của bản phát hành;
  - runbook in sẵn lệnh C1 đầy đủ, chỉ thay link approval.
- **Runbook D4 sai:** worker từ xa không ghi log mỗi heartbeat, nên `journalctl` trống vẫn có thể là bình thường. Lần này kiểm bằng `worker_instances.last_heartbeat_at` và giao diện. Sửa runbook ở bản sau.
- Lệnh kiểm `release.env` trong phiên dùng sai tên khoá (`API_IMAGE`); `deploy.sh` ghi `IMAGE_API` / `IMAGE_WEB`.
- Cờ đang bật giữ nguyên nấc 1–2 (`CLAUDE_MANAGER_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`).
- Không rollback.

## 7. Owner cần kiểm tra

- [ ] (Không chặn) Tên file + SHA-256 backup lần 2: `sudo ls -1t <BACKUP_DIR> | head -2` nếu muốn bổ sung.
- [ ] Xác nhận các số liệu VPS ở §3–§5 khớp output đã dán.
- [ ] Xác nhận `APPROVAL_RECORD.md`, gồm mục §3 về lần chạy nhầm.
- [ ] Review PR #256 (D-2026-12-19-01, deploy trễ trong khung).
