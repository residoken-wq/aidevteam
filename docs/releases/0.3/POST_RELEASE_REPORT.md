# Release 0.3: Post-release report

> **Trạng thái: `RELEASED`** (production, 05/12/2026 17:36 +07) · Soạn 05/12/2026 · Người soạn: Claude (AI), từ output Owner gửi trong phiên và dữ liệu GitHub API. Claude **không** đăng nhập VPS hay production.
> File này không chứa secret nào. `RELEASE_MANIFEST.md` giữ nguyên, để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Phiên bản | `0.3.0` |
| `target_sha` | `0c31870baade43123a206dbe6c6dce6d0e72d9d3` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:7493203cd9afcd398fe89bdc48335a5a2d81a8d9b8b38613394c7121a1dcf8a7` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:6e0d7834bb259da3e64d3107f094215401cb18d694c33ae4df1f41d1b1eb838a` |
| `pipeline_run_id` | ci `47507033606` · build-image `47507033582` |
| `release_manifest_digest` | `sha256:1c6ed2d33b4397b8d192b4201166b2dcfd3496e29ea3593971cbba782c43fb54`, tính từ manifest tại commit `39d0954` (PR #121) |
| Policy | **v1.0.2**. Đây là release đầu tiên theo bản này |
| Môi trường | VPS `192.168.250.40`, web `:3301` qua NPM, `https://aicenter.conix.cloud`; không staging |
| Bản trước (để rollback) | 0.2.0, `0602ce1` |

## 2. Approval (nguồn: comment trên PR #121, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| Production (trước deploy) | [#issuecomment-7436546335](https://github.com/residoken-wq/aidevteam/pull/121#issuecomment-7436546335) | `228839459` | 2026-12-05T10:34:23Z | Digest khớp, chưa sửa sau khi đăng. Deploy 10:36:10Z, trong TTL 120 phút |
| UAT (sau deploy) | [#issuecomment-7436678022](https://github.com/residoken-wq/aidevteam/pull/121#issuecomment-7436678022) | `228839459` | 2026-12-05T10:45:16Z | Digest khớp, chưa sửa sau khi đăng |

- Cách bù cho `claude_review_status_passed` và đánh giá high-risk (manifest §6): Owner chấp nhận bằng chính comment `/approve-production`.
- `APPROVAL_RECORD.md`: Claude soạn; người vận hành/Owner (`228839459`) **đã xác nhận** lúc 2026-12-05T10:47:47Z, trạng thái `RECORDED`.

## 3. Ngoại lệ: lô thứ hai trong cùng ngày

Policy 1.0.2 quy định `batch_strategy: one_manifest_per_project_per_day`. Ngày 05/12 đã có lô Release 0.2 lúc 13:00 (+07). Manifest 0.3 xếp lịch train 06/12 14:00 và ghi trước ở G-05: "❌ nếu deploy ngày 05/12".

Owner comment `/approve-production` rồi deploy lúc 17:36 (+07) cùng ngày. Claude ghi việc này là **ngoại lệ do Owner quyết định** (D-2026-12-05-08).
- Lý do (Owner, trong phiên 05/12): "test release.sh lần đầu".
- Chưa có cơ chế chặn tự động. P6-03 (đang làm) thêm ràng buộc DB `UNIQUE (project_id, train_date)` cho bản ghi train. Deploy tay qua `release.sh` vẫn không bị chặn.

## 4. Diễn biến (UTC; giờ Việt Nam = UTC+7)

| Thời điểm (UTC) | Sự kiện | Nguồn |
|---|---|---|
| 05/12 10:34:23 | Owner comment `/approve-production` | GitHub API |
| 05/12 10:35:42 | `release.sh` bước 4: backup `aidevteam-20261205T103542Z.dump`, sha256 `850e3ff7c3047bc696c69e3e62adfece6d12579f2e50bcc087547e195412f22e` | Khối tóm tắt |
| 05/12 10:35–10:36 | Bước 5: migrate `0031_release_manifests`, `0032_release_approval_receipts` | Khối tóm tắt |
| 05/12 10:36:07 | Api khởi động: `policy_loaded version=1.0.2` | `docker logs` của Owner |
| 05/12 10:36:10 | `operator=root action=deploy result=OK` | `deploy.log` |
| 05/12 sau deploy | Smoke `api-live`, `api-ready`, `web-root` PASS; smoke công khai bỏ qua (`--skip-public-smoke`) | Khối tóm tắt |
| 05/12 sau deploy | Header domain kiểm từ máy ngoài VPS | Output Owner |
| 05/12 10:45:16 | Owner comment `/approve-uat` | GitHub API |

Trong lúc health check có một dòng `curl: (7) Failed to connect to 192.168.250.40 port 3301`. Dòng này xuất hiện khi container web đang khởi động lại. Lần thử sau đạt, `deploy.sh` ghi `result=OK`.

## 5. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `api-live`, `api-ready`, `web-root` (trên VPS) | **PASS** | `api-ready` PASS nghĩa là schema đạt mức image yêu cầu |
| Policy nạp đúng phiên bản | **PASS** | `policy_loaded version=1.0.2` |
| Header domain (ngoài VPS) | **PASS** | `/` → `307`; có `X-Content-Type-Options: nosniff`, CSP, `Strict-Transport-Security: max-age=63072000; preload` |
| UAT 1: đăng nhập, dữ liệu cũ còn | **PASS** (Owner) | Ảnh trang Dự án: project `test01` còn nguyên |
| UAT 2: Kanban, mở task | **PASS** (Owner) | Ảnh Kanban của `Test01`, task `#1` |
| UAT 3: Duyệt release chỉ đọc | **PASS** (Owner) | Owner: "không thấy nút duyệt" |
| UAT 4–6: `/inbox`, ẩn "Tạo issue"/"Claude review", đăng xuất | **PASS** theo việc Owner ký UAT | Owner không gửi kết quả riêng từng mục; ảnh Kanban không có "Tạo issue" hay "Claude review" |
| Ký UAT | **Đã ký** | `/approve-uat` 10:45:16Z |

## 6. Migration và backup

| Mục | Giá trị |
|---|---|
| Kiểm tra điều kiện 0032 | `release_approvals` rỗng (runbook A5). Migration 0032 chạy không lỗi |
| Migration áp | 0031, 0032; `release.sh` xác nhận còn 0 pending |
| Backup trước migrate | `aidevteam-20261205T103542Z.dump`, sha256 `850e3ff7…412f22e` |
| Rollback | Không cần. Nếu cần: `deploy.sh --rollback` quay về 0.2, giữ schema 0032 (manifest §5) |

## 7. Bài học
1. **`release.sh` dùng lần đầu, chạy trọn 8 bước.** Lệnh đầu ra có backup kèm checksum và migration, nên báo cáo này không cần hỏi thêm output nào như ở 0.2.
2. **Quy tắc 1 lô/ngày chưa được chặn.** Đề xuất: P6-03 có bản ghi train; P6-08 (gate lúc deploy) kiểm tra bản ghi train trước khi cho deploy.
3. **Script hồ sơ ghi cứng policy 1.0.1.** Phát hiện khi soạn manifest này; đã sửa ở PR #122.

## Owner cần kiểm tra
- [x] Bổ sung lý do deploy 0.3 trong ngày 05/12 (mục 3, D-2026-12-05-08).
- [x] Xác nhận `APPROVAL_RECORD.md` (đã xác nhận 05/12).
- [ ] Code do AI viết, cần người review trước khi merge.
