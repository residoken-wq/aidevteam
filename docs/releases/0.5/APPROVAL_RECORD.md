# Release 0.5.0: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #209. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `186ca77` | `sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f` (`git show 186ca77:docs/releases/0.5/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt theo output Owner gửi: `docker compose ps` 4 service chạy api `sha256:6e5848cc…`, web `sha256:681e05db…`; `summary.txt` cùng digest. Claude không truy cập VPS |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: Claude theo dõi `ci` 48751585472 và `build-image` 48751585391 tới `completed/success`, head `f51c5de` (11/12, `gh run watch --exit-status`) |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-12T02:42:08Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-209-uat-7643114945` | `pr-209-prod-7642567084` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-12T03:10:33Z` | `2026-12-12T02:39:43Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f` | `sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f` |
| `target_sha` | `f51c5dece5eb3e1ab72b2224d718a10b825f4eb2` | `f51c5dece5eb3e1ab72b2224d718a10b825f4eb2` |
| `pipeline_run_id` | `48751585472` (ci) · `48751585391` (build-image) | `48751585472` (ci) · `48751585391` (build-image) |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/209#issuecomment-7643114945 | https://github.com/residoken-wq/aidevteam/pull/209#issuecomment-7642567084 |
| `recorded_at` | `2026-12-12` sau `03:10:33Z` (Claude đối chiếu qua GitHub API: user ID, `type=User`, chưa sửa, digest khớp) | `2026-12-12T02:40:05Z` (Claude đối chiếu qua GitHub API, trước C1) |
| Người vận hành ghi (GitHub user ID số) | UNVERIFIED | UNVERIFIED |

## 2b. Khung train

- Lô 0.5 chạy ở **khung 09:00 ngày 12/12/2026**, không phải khung 14:00 ghi trong `RELEASE_MANIFEST.md` §1. Owner quyết định trong phiên ngày 12/12 ("khung 09:00"), để test trước khi họp team.
- Policy 1.0.3 chỉ cấm deploy sớm hơn mốc khung quá 15 phút. Deploy `02:42:08Z` (09:42 +07) muộn hơn mốc 09:00 nên hợp lệ. Khung 09:00 ngày 12/12 chưa có lô nào; khung 14:00 còn trống.
- `manifest.json` không chứa giờ deploy, nên digest đã duyệt không đổi.
- Không mở train trong DB (runbook A8 ghi chú: chạy `--manual-approval`).

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.
