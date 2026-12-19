# Release 0.8.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ GitHub API và output Owner dán trong phiên 19/12/2026.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #255. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản được phép viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| Chưa bị sửa (`created_at == updated_at`) | Đạt trên cả hai comment (GitHub API, 19/12) |
| Digest trong comment = digest manifest | `sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843` (`docs/releases/0.8/manifest.json`, PR #255) |
| `target_sha` + image trên VPS khớp manifest | Đạt ở lần deploy thứ hai: `docker compose ps` (Owner dán) cho thấy `api`, `notifier`, `worker` chạy `aidevteam-api@sha256:aa334b45…`, `web` chạy `aidevteam-web@sha256:047f665b…`. Lần chạy thứ nhất **không** khớp (§3) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: `50255198134` (ci) và `50255198061` (build-image) `success` trên `7b7bdec` |
| Deploy trong TTL | Đạt: approval `05:36:08Z`, TTL 120 phút tới `07:36:08Z`; api 0.8 khởi động `05:49:08Z` |
| Khung train | Khung `09:00` ngày 19/12, deploy trễ theo quyết định Owner trong phiên ("tao muốn release 0.8 bây giờ"). Đề xuất ghi D-2026-12-19-01 ở PR #256 |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-255-uat-7861958537` | `pr-255-prod-7861680184` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-19T05:58:19Z` | `2026-12-19T05:36:08Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843` | `sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843` |
| `target_sha` | `7b7bdec441e681f1f61ce010728609582e5c1dff` | `7b7bdec441e681f1f61ce010728609582e5c1dff` |
| `pipeline_run_id` | `50255198134` | `50255198134` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/255#issuecomment-7861958537 | https://github.com/residoken-wq/aidevteam/pull/255#issuecomment-7861680184 |
| `recorded_at` | `2026-12-19` (Claude soạn; chờ Owner xác nhận) | `2026-12-19` (Claude soạn; chờ Owner xác nhận) |
| Người vận hành ghi (GitHub user ID số) | `228839459` (Owner chạy runbook) | `228839459` (Owner chạy runbook) |

## 3. Lần chạy nhầm file release-env (Owner đồng ý ghi, 19/12)

Approval production `7861680184` được dùng cho **hai** lần chạy `release.sh`:

| Lần | Giờ (UTC) | Lệnh (từ `history` Owner dán) | Kết quả |
|---|---|---|---|
| — | trước 05:40 | `--release-env /etc/aidevteam/release-0.8.env --approval-ref "<link comment /approve-production>"` | `release.sh` từ chối ngay ở bước kiểm tham số (`--approval-ref` sai định dạng). Không đổi gì |
| 1 | 05:40:17–05:41:07 | `--release-env /etc/aidevteam/release-0.6.env --approval-ref …#issuecomment-7861680184` | **Nhầm file.** Deploy lại đúng image 0.6 (`1326968b…` / `8162c611…`). Backup `aidevteam-20261219T054017Z.dump` (SHA-256 `c0a850f475f812d5fa8d2f066bd9b8ab4556df56093a498145144b7eca95bad4`), không có migration, `result=OK`, smoke PASS. Bằng chứng `/opt/aidevteam/evidence/20261219T053743Z`. **Phiên bản production không đổi** |
| 2 | ~05:48–05:49 | `--release-env /etc/aidevteam/release-0.8.env --approval-ref …#issuecomment-7861680184` | Deploy 0.8 đúng digest manifest. Đây là lần deploy được ghi ở §2 |

- `deploy.log` có dòng `result=OK` cho lần 1, gắn với approval 0.8 nhưng chạy image 0.6. Dòng đó **không** phải deploy 0.8.
- Không có lô nào khác trong ngày 19/12.
- Nguyên nhân: gõ nhầm tên file ở tham số `--release-env`. `release.sh` chưa đối chiếu image trong release-env với `manifest.json` khi chạy `--manual-approval`. Đề xuất bổ sung kiểm này ở bản sau (gate P6-08 đã làm khi chạy chế độ gate).
