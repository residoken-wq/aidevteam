# Release 0.9.2: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.9.2` | — |
| Thời điểm production dự kiến | Khung `14:00` ngày 2026-12-21 (Asia/Ho_Chi_Minh); deploy sớm nhất 13:45 | Owner yêu cầu trong phiên 21/12/2026 |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `9e700640ccded8fcbed854a612f289a4ddd1b4ba` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:c3ed36bd158e5fbe8386f5d59908cd5731c71ad7ddd8f6391a5b972879ae9909` | build-image run 50738662468 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:67d4d14fcbe8283b2a73d21f0276b407e2fa0b78a28702d0bdfda9e4dff92496` | build-image run 50738662468 |
| `pipeline_run_id` | `50738662466` (ci) · `50738662468` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `dea8eb81727d7679a37231ccb0c11e28fa0a2bde` (`dea8eb8`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:c89f746d8f33f12487fca2add9d90aa9ade8fcabddb80de30f10dfd4e20f47f0`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:1ca4f69381964e937ed00f996b7b2b74bb89196e64989a1aaf6923eb922be9aa` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `dea8eb8`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Đánh dấu ticket trùng** (#292, P8-07C) | `PUT/DELETE /support/products/:id/tickets/:ticketId/duplicate-of`: maintainer, org_admin liên kết thủ công ticket trùng với ticket gốc (cùng product). Trạng thái ticket không tự đổi. Audit chỉ ghi ID | Migration 0048. Áp dụng ngay, không cờ |
| **Đề xuất sửa KB từ ticket, duyệt four-eyes** (#296, P9-06B) | Trang `/support/<slug>/kb/proposals`; maintainer/org_admin tạo đề xuất, **chỉ org_admin khác người tạo** được duyệt/từ chối (D-2026-12-20-16). Đề xuất đã duyệt không tự sửa tài liệu KB | Migration 0049 (bảng mới + trigger chặn sửa/xoá). Quyền mới `support_kb_proposal:read/create` (maintainer, org_admin), `support_kb_proposal:review` (org_admin) |
| **Gửi phản hồi trạng thái vào widget** (#295, P8-10C) | Nút "Gửi vào widget" ở trang ticket: gửi bản nháp phản hồi trạng thái (chỉ mẫu có sẵn, không sửa tự do) thành tin nhắn hệ thống trong hội thoại của người gửi ticket. Người bấm gửi (maintainer, org_admin); bản nháp bị chặn thì không gửi; audit không chép nội dung | **Tin nhắn tới người dùng cuối.** Chỉ có tác dụng khi widget CSKH đang dùng; gateway CSKH đang tắt trên production (D3 của 0.9.1: gateway `404`) |
| **`/api/*` đi qua route handler** (#297, FIX-05B) | Web không còn rewrite `/api/*` trong `next.config.ts`; thay bằng route handler `app/api/[...path]/route.ts` đọc `API_INTERNAL_URL` lúc chạy (compose đã đặt `http://api:3001`). Response `/api/*` luôn có header bảo mật kể cả khi api lỗi. Phần `/auth/*` của KI-008 vẫn mở | **Mọi lời gọi dữ liệu từ trình duyệt đi qua đường mới**: UAT phải thử đăng nhập, tải trang, thao tác ghi |
| **Người duyệt tài liệu hợp lệ** (#302, P9-05B) | Contract `doc-artifact`: danh sách người duyệt hợp lệ, ngoại lệ tự duyệt có ghi lại (D-2026-12-20-14) | Chỉ contract, chưa có UI |
| **Sửa `release-prepare.sh`** (#312, FIX-06) | Nhận thư mục bản vá `docs/releases/X.Y.Z/` | Bước 1 tự cài bản mới (A2) |
| Khác | ADR-007 ACCEPTED, ADR-008 PROPOSED (#294); E2E (#299); hồ sơ 0.9.1 (#311, #313) | Không ảnh hưởng hành vi |

- **Có 2 migration** (0048, 0049), chỉ thêm bảng/ràng buộc/trigger; không xoá cột, không sửa dữ liệu. 0048 thêm ràng buộc `UNIQUE (id, org_id, product_id)` trên `support_tickets` (luôn thoả vì `id` là khoá chính).
- **Không** có cờ mới, **không** cần đổi `app.env`. Cờ đang bật giữ nguyên: `CLAUDE_MANAGER_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`.
- **Có quyền RBAC mới** (`support_kb_proposal:*`), gán theo D-2026-12-20-16. Không ai tự có thêm quyền ngoài vai trò hiện tại.
- Lưu ý vận hành: nếu org chỉ có 1 org_admin thì đề xuất KB do người đó tạo không duyệt được (four-eyes, đúng thiết kế).

## 3. PR merge từ `dea8eb8` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #292 | 2026-12-21 | feat(support): manual duplicate ticket linking with audit [P8-07C] |
| #294 | 2026-12-21 | docs(adr): accept ADR-007 per Owner decisions, propose ADR-008 admin key [ADR-007B] |
| #295 | 2026-12-21 | feat(support): publish approved status feedback into widget conversation [P8-10C] |
| #296 | 2026-12-21 | feat(support): KB edit proposals from tickets with four-eyes review [P9-06B] |
| #297 | 2026-12-21 | fix(web): proxy /api via route handler so upstream errors carry security headers [FIX-05] |
| #299 | 2026-12-21 | test(e2e): cover duplicate ticket link and KB proposal four-eyes [E2E-15] |
| #302 | 2026-12-21 | feat(contracts): enforce doc reviewer eligibility and self-review exception [P9-05B] |
| #311 | 2026-12-21 | release: 0.9.1 manifest frozen at dea8eb8 [REL-0.9.1] |
| #312 | 2026-12-21 | fix(deploy): accept X.Y.Z manifest path in release-prepare [FIX-06] |
| #313 | 2026-12-21 | docs(release): 0.9.1 post-release report and approval record [REL-0.9.1] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 50738662466 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 50738662468 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0048_support_ticket_duplicate_links` | Bảng `support_ticket_duplicate_links` + ràng buộc unique trên `support_tickets` | Thêm (additive) |
| `0049_support_kb_edit_proposals` | Bảng `support_kb_edit_proposals`, index, trigger chặn sửa/xoá đề xuất đã duyệt và chặn TRUNCATE | Thêm (additive) |

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `14:00`; lô thứ hai trong ngày 21/12/2026 (lô đầu là 0.9.1, tính cho khung 09:00 theo D-2026-12-21-01). Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]` trước khi migrate.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về dea8eb81727d7679a37231ccb0c11e28fa0a2bde (api: ghcr.io/residoken-wq/aidevteam-api@sha256:c89f746d8f33f12487fca2add9d90aa9ade8fcabddb80de30f10dfd4e20f47f0; web: ghcr.io/residoken-wq/aidevteam-web@sha256:1ca4f69381964e937ed00f996b7b2b74bb89196e64989a1aaf6923eb922be9aa): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f
```
