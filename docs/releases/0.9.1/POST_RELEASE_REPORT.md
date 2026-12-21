# Release 0.9.1: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ output bước 1 và bước 3 do Owner dán trong phiên 21/12/2026 và từ GitHub API (bản nháp đầu do `pnpm release:report` sinh).
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.9.1` |
| `target_sha` | `dea8eb81727d7679a37231ccb0c11e28fa0a2bde` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:c89f746d8f33f12487fca2add9d90aa9ade8fcabddb80de30f10dfd4e20f47f0` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:1ca4f69381964e937ed00f996b7b2b74bb89196e64989a1aaf6923eb922be9aa` |
| `pipeline_run_id` | `50698090734` (ci) · `50698090693` (build-image) |
| `release_manifest_digest` | `sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea` (PR #311) |
| Môi trường | production |
| Bản trước (để rollback) | 0.9.0 `03e2df3`, release-env `/etc/aidevteam/release-0.9.env` |
| Kết quả | **THÀNH CÔNG**, deploy `2026-12-21T04:53:58Z` (11:53 giờ VN) |
| Quy trình | 3 bước OPS-15, lần chạy thật đầu tiên |

## 2. Approval (nguồn: comment trên PR #311, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/311#issuecomment-7900071232 | `228839459` | `2026-12-21T02:56:29Z` | `RECORDED`: digest khớp, chưa sửa, deploy sau 116 phút 57 giây (trong TTL 120 phút) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/311#issuecomment-7902082245 | `228839459` | `2026-12-21T04:58:58Z` | `RECORDED`: digest khớp, chưa sửa |

Chi tiết: `APPROVAL_RECORD.md`.

## 3. Diễn biến (giờ VN; mốc có dấu `~` là ước lượng từ phiên làm việc)

| Thời điểm | Sự kiện |
|---|---|
| 08:54 | Owner yêu cầu hướng dẫn deploy lúc 09:00. Hồ sơ 0.9.1 chưa có nên không kịp khung 09:00. Owner đổi giờ sang 10:00 (D-2026-12-21-01, ngoại lệ một lần) |
| ~09:10 | Mở PR #311 (hồ sơ 0.9.1 chốt ở `dea8eb8`); Owner merge |
| trước 10:12 | Bước 1 lần 1 **dừng**: `invalid argument: --manifest-path must look like docs/releases/X.Y/manifest.json` |
| 09:56 | Owner comment `/approve-production` |
| 10:14 | Owner merge PR #312 (FIX-06): regex nhận thêm `X.Y.Z`, có test |
| trước 11:53 | Cài lại script, bước 1 lần 2: A1–A9 OK (`main=62d7795`) |
| 11:53:23 | `[4/8]` backup OK |
| 11:53:26 | `[6/8]` deploy bắt đầu |
| 11:53:58 | `result=OK` |
| ngay sau đó | Smoke `[7/8]` PASS, D1–D5 OK |
| 11:58:58 | Owner comment `/approve-uat` (UAT đạt) |

## 4. Kiểm tra

| Mục | Kết quả |
|---|---|
| A1 checksum `manifest.json` (`b91dde76…`) + `release.sh` (`5a149ee0…`) | OK |
| A2 các script deploy khác khớp repo | OK |
| A3 `/etc/aidevteam/release-0.9.1.env` | OK |
| A4 pull image | OK |
| A5 cờ bật `CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED` | OK, đúng `--expected-flags` |
| A6 migration `0047` → `0047` | OK |
| A7 dry-run | OK |
| A8 đăng ký manifest đúng digest | OK |
| A9 0 run `remote_coding` đang chạy; 10 instance worker từ xa đã đăng ký | OK |
| `[3/8]` danh sách cờ bật (Owner gõ `yes`) | Đúng 3 cờ như trên |
| Smoke `api-live`, `api-ready`, `web-root` | PASS (public smoke bỏ qua theo thiết kế) |
| D1 4 service `running`, image 0.9.1, `policy_loaded version=1.0.3`, worker started | OK |
| D2 health `200` | OK |
| D3 gateway CSKH `404` (tắt), Worker API `401` | OK |
| D5 migration `0047\|run_patch_proposals` | OK |
| D4 3 worker từ xa gửi heartbeat sau deploy | OK |
| UAT trên trình duyệt | **ĐẠT** (Owner xác nhận và comment `/approve-uat`) |

## 5. Migration và backup

| Mục | Giá trị |
|---|---|
| Migration áp | Không có (`Pending migrations: none`) |
| Backup trước deploy | `aidevteam-20261221T045323Z.dump`, 258.769 byte, sha256 `cb0b1a9e7c8b08c3d4eba01d0ac8326a650b8ba81a2ced5f52e2114a7869998b` |
| Retention | Xoá `aidevteam-20261212T024107Z.dump` |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261221T045040Z/summary.txt` |

## 6. Vấn đề và bài học

1. **Bước 1 không nhận thư mục bản vá** (`docs/releases/0.9.1/`). Đã sửa ở #312 (FIX-06), kèm test. Công cụ 3 bước được viết và test với thư mục `X.Y`, chưa có ca bản vá. 0.9.1 là lần chạy thật đầu tiên nên lỗi mới lộ ra.
2. **Approval production được comment trước khi bước 1 thành công.** Digest không đổi nên approval vẫn đúng đối tượng. Tuy vậy, thứ tự này lệch `RELEASE_AUTOMATION.md` §5.0, và khi deploy TTL chỉ còn khoảng 3 phút. Lần sau: chỉ comment sau dòng `STEP 1 DONE`.
3. **`curl: (7) Failed to connect … port 3301`** xuất hiện ở `[6/8]` ngay sau khi container khởi động. Deploy vẫn `result=OK`, smoke `web-root` PASS, D1 OK, nên nhiều khả năng web chưa kịp lắng nghe. Cần xem lệnh `curl` trong `deploy.sh` có retry không (chưa xác minh; đề xuất task riêng).
4. **Giờ deploy thực tế là 11:53**, trễ so với mốc 10:00 của ngoại lệ D-2026-12-21-01, do lỗi (1). Policy không cấm deploy sau mốc. Lô này tính là lô của khung 09:00; khung 14:00 hôm nay vẫn còn.

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md`, nhất là ghi chú về thứ tự bước (§4 của file đó).
- [ ] Xác nhận UAT đạt như ghi ở §4.
- [ ] Quyết định có mở task kiểm tra `curl` trong `deploy.sh` (§6-3) không.
