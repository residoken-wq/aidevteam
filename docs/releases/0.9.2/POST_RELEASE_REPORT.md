# Release 0.9.2: Post-release report

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Claude soạn từ output bước 1 và bước 3 do Owner dán trong phiên 21/12/2026 và từ GitHub API (bản nháp đầu do `pnpm release:report` sinh).
> File này không chứa secret nào. `manifest.json` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Repo | `residoken-wq/aidevteam` |
| Phiên bản | `0.9.2` |
| `target_sha` | `9e700640ccded8fcbed854a612f289a4ddd1b4ba` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:c3ed36bd158e5fbe8386f5d59908cd5731c71ad7ddd8f6391a5b972879ae9909` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:67d4d14fcbe8283b2a73d21f0276b407e2fa0b78a28702d0bdfda9e4dff92496` |
| `pipeline_run_id` | `50738662466` (ci) · `50738662468` (build-image) |
| `release_manifest_digest` | `sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f` (PR #314) |
| Môi trường | production |
| Bản trước (để rollback) | 0.9.1 `dea8eb8`, release-env `/etc/aidevteam/release-0.9.1.env` |
| Khung train | `14:00` ngày 21/12/2026, lô thứ hai trong ngày |
| Kết quả | **THÀNH CÔNG**, deploy `2026-12-21T07:13:11Z` (14:13 giờ VN) |

## 2. Approval (nguồn: comment trên PR #314, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID số) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| `production` | https://github.com/residoken-wq/aidevteam/pull/314#issuecomment-7904559138 | `228839459` | `2026-12-21T07:09:19Z` | `RECORDED`: digest khớp, chưa sửa, deploy sau 3 phút 32 giây (trong TTL 120 phút) |
| `uat` | https://github.com/residoken-wq/aidevteam/pull/314#issuecomment-7904666612 | `228839459` | `2026-12-21T07:14:37Z` | `RECORDED`: digest khớp, chưa sửa |

Chi tiết: `APPROVAL_RECORD.md`.

## 3. Diễn biến (giờ VN)

| Thời điểm | Sự kiện |
|---|---|
| 13:55 | Mở PR #314 (hồ sơ 0.9.2 chốt ở `9e70064`) |
| ~14:02 | Owner merge #314 (`main=4ff2185`) |
| trước 14:09 | Bước 1: A1–A9 OK, `STEP 1 DONE` |
| 14:09:19 | Owner comment `/approve-production` |
| 14:10:15 | Claude đối chiếu approval: khớp |
| 14:12:42 | `[4/8]` backup OK |
| 14:12:42–14:12:51 | `[5/8]` áp migration 0048, 0049; `Migrate OK (0 pending)` |
| 14:12:51 | `[6/8]` deploy bắt đầu |
| 14:13:11 | `result=OK` |
| ngay sau đó | Smoke `[7/8]` PASS, D1–D5 OK |
| 14:14:37 | Owner comment `/approve-uat` (UAT đạt) |

## 4. Kiểm tra

| Mục | Kết quả |
|---|---|
| A1 checksum `manifest.json` (`d23963f8…`) + `release.sh` (`5a149ee0…`) | OK |
| A2 các script deploy khác khớp repo | OK |
| A3 `/etc/aidevteam/release-0.9.2.env` | OK |
| A4 pull image | OK |
| A5 cờ bật `CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED` | OK, đúng `--expected-flags` |
| A6 migration `0047` → mong đợi `0049` | OK |
| A7 dry-run | OK |
| A8 đăng ký manifest đúng digest | OK |
| A9 0 run `remote_coding` đang chạy; 11 instance worker từ xa đã đăng ký | OK |
| `[3/8]` danh sách cờ bật (Owner gõ `yes`) | Đúng 3 cờ như trên |
| Smoke `api-live`, `api-ready`, `web-root` | PASS (public smoke bỏ qua theo thiết kế) |
| D1 4 service `running`, image 0.9.2, `policy_loaded version=1.0.3`, worker started | OK |
| D2 health `200` | OK |
| D3 gateway CSKH `404` (tắt), Worker API `401` | OK |
| D5 migration `0049\|support_kb_edit_proposals` | OK |
| D4 3 worker từ xa gửi heartbeat sau deploy | OK |
| UAT trên trình duyệt | **ĐẠT** (Owner xác nhận và comment `/approve-uat`) |

## 5. Migration và backup

| Mục | Giá trị |
|---|---|
| Migration áp | `0048_support_ticket_duplicate_links`, `0049_support_kb_edit_proposals` |
| Backup trước migrate | `aidevteam-20261221T071241Z.dump`, 259.221 byte, sha256 `88c9478457e0d6eb1b62941c40f9969416b7713ba5bde2e07d942e20f7c83c56` |
| Retention | Xoá `aidevteam-20261212T193001Z.dump` |
| Bằng chứng trên VPS | `/opt/aidevteam/evidence/20261221T071157Z/summary.txt` |

## 6. Ghi chú

1. Lần này đi đúng thứ tự §5.0 (bước 1 → approval → Claude đối chiếu → bước 3), khác 0.9.1.
2. Dòng `curl: (7) Failed to connect … port 3301` của 0.9.1 **không** xuất hiện lần này. Điều đó củng cố giả thuyết lần trước là web khởi động chậm, chưa phải lỗi cố định.
3. `/approve-uat` ghi lúc 14:14:37, khoảng 1,5 phút sau khi deploy xong. Phạm vi UAT là theo xác nhận của Owner; hồ sơ không có danh sách ca đã chạy. Đề nghị Owner ghi thêm (nếu có) các mục đã thử, nhất là phần `/api/*` qua route handler (#297): đăng nhập, tải trang, thao tác ghi.
4. Rollback (nếu cần): `deploy.sh --rollback` về image 0.9.1. **Không** chạy migrate down trên production; 0048, 0049 chỉ thêm bảng nên image 0.9.1 vẫn chạy được với schema mới (chưa thử trên production, `UNVERIFIED`).

## 7. Owner cần kiểm tra

- [ ] Xác nhận `APPROVAL_RECORD.md`.
- [ ] Ghi thêm (nếu có) các ca UAT đã thử (§6-3).
