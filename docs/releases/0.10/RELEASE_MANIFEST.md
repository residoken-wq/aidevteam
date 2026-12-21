# Release 0.10.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.10.0` | — |
| Thời điểm production dự kiến | Khung `09:00` ngày 2026-12-22 (Asia/Ho_Chi_Minh); deploy sớm nhất 08:45 | Owner yêu cầu trong phiên 21/12/2026 ("deploy bản mới nhất lúc 9:00 ngày 22/12") |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `cb775a792a676cbc62a4172dc84064382022445c` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:90153ca06a78d35f9662617466e4de3025c5ea9bde1238c4bb18293fea271d1f` | build-image run 50862231281 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:124091637f684b94bee40205a5a43b391cea13c15ed7507f5be311d85c57e4db` | build-image run 50862231281 |
| `pipeline_run_id` | `50862231546` (ci) · `50862231281` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `9e700640ccded8fcbed854a612f289a4ddd1b4ba` (`9e70064`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:c3ed36bd158e5fbe8386f5d59908cd5731c71ad7ddd8f6391a5b972879ae9909`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:67d4d14fcbe8283b2a73d21f0276b407e2fa0b78a28702d0bdfda9e4dff92496` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `9e70064`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Tối đa 1 run đang chờ/đang chạy mỗi task** (#327, P10-03B; D-2026-12-21-04) | Migration 0050 tạo unique index một phần `agent_runs (task_id) WHERE status IN ('QUEUED','RUNNING')`. `RunDispatchService` kiểm trước và đổi lỗi 23505 thành `409 task_run_active` | **Migration 0050 fail closed** nếu dữ liệu đang có task nhiều hơn 1 run active. Phải chạy câu SELECT kiểm tra ở mục 5 **trước** bước 1 |
| **Thông báo 409 `task_run_active`** (#334, UX-08) | Form giao việc hiện "Task đang có một lượt chạy chờ hoặc đang chạy. Chờ lượt đó kết thúc hoặc hủy nó trước khi chạy lại." | Áp dụng ngay |
| **`/auth/*` đi qua route handler** (#326, FIX-05C; D-2026-12-21-03) | Bỏ rewrite `/auth/:path*`; route handler `app/auth/[...path]/route.ts` dùng chung `lib/api-proxy.ts` với `/api/*`. API lỗi → 502, timeout → 504, luôn kèm header bảo mật. Đóng phần còn lại của KI-008 | **Luồng đăng nhập/đăng xuất đi qua đường mới**: UAT B8-1, B8-2 |
| **Trang `/guide` mục CSKH** (#322, UX-07) | 8 bước CSKH cho tính năng 0.9.2 | Chỉ nội dung |
| Khác (không đổi hành vi production) | Đề xuất evidence connectors (#317); kiểm tra tương thích migration (#321); test migration nhanh hơn (#324); test abuse CSKH (#325); runner chụp màn hình tài liệu (#329, chưa chạy thật); plan đa tổ chức v1.1 + quyết định D-2026-12-21-03..26 (#323, #330); kiểm kê và test cô lập tenant (#331, #335, #336); tài liệu vận hành (#328); backlog (#316, #337); hồ sơ 0.9.2 (#314, #315, #318, #319); bằng chứng ruleset (#320); JSDoc (#333) | Không ảnh hưởng hành vi |

- **Có 1 migration** (0050), chỉ thêm index; không xoá cột, không sửa dữ liệu.
- **Không** có cờ mới, **không** cần đổi `app.env`. Cờ đang bật giữ nguyên: `CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED`.
- **Không** có quyền RBAC mới.

## 3. PR merge từ `9e70064` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #314 | 2026-12-21 | release: 0.9.2 manifest frozen at 9e70064 [REL-0.9.2] |
| #315 | 2026-12-21 | docs(release): 0.9.2 post-release report and approval record [REL-0.9.2] |
| #316 | 2026-12-21 | docs(backlog,reports): update backlog and known issues after 0.9.1 and 0.9.2 [DOC-BL22] |
| #317 | 2026-12-21 | docs(architecture): propose Sentry and PostHog evidence connectors [P8-06A] |
| #318 | 2026-12-21 | docs(release): rewrite next UAT checklist as 5-minute smoke plus 0.9.1/0.9.2 cases [DOC-UAT10] |
| #319 | 2026-12-21 | docs(release): end-user release notes for 0.9.1 and 0.9.2 [DOC-RN092] |
| #320 | 2026-12-21 | fix(scripts): expect ci+e2e required checks; record main ruleset enforced [G04-ENF] |
| #321 | 2026-12-21 | feat(scripts): add migration backward-compatibility checker [OPS-17] |
| #322 | 2026-12-21 | feat(web): guide covers duplicate tickets, KB proposals and widget send [UX-07] |
| #323 | 2026-12-21 | docs(governance): record Owner decisions from 21/12 form [DEC-20261221] |
| #324 | 2026-12-21 | test(db): run per-migration tests only up to the target migration [TEST-12] |
| #325 | 2026-12-21 | test(api): abuse regression tests for 0.9.1/0.9.2 support endpoints [P10-01C] |
| #326 | 2026-12-21 | fix(web): serve /auth/* through a route handler with security headers [FIX-05C] |
| #327 | 2026-12-21 | feat(runs): allow at most one queued or running run per task [P10-03B] |
| #328 | 2026-12-21 | docs(ops): record approved RPO/RTO, run alert thresholds and KI updates [DOC-OPS21] |
| #329 | 2026-12-21 | feat(docs): Playwright capture runner for the approved seed_demo_v1 plan [P9-03B] |
| #330 | 2026-12-21 | docs(architecture): propose multi-org upgrade plan v1.1 on existing infra [MO-01] |
| #331 | 2026-12-21 | chore(security): tenant scope inventory script and report [MO-02] |
| #333 | 2026-12-21 | docs(web): describe route-handler proxy in apiInternalUrl JSDoc [FIX-05D] |
| #334 | 2026-12-21 | feat(web): explain 409 task_run_active on dispatch [UX-08] |
| #335 | 2026-12-21 | test(api): two-org harness reproducing cross-org worker claim and shared budget [MO-03] |
| #336 | 2026-12-21 | test(api): cross-org aggregate leak repros for agent monitor and GitHub status/sync [P10-02C] |
| #337 | 2026-12-21 | docs(backlog): record Dec 21 merges and add multi-org tasks MO-04..MO-16 [DOC-BL23] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 50862231546 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 50862231281 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0050_agent_runs_one_active_per_task` | Khối `DO` báo lỗi nếu có task nhiều hơn 1 run `QUEUED`/`RUNNING`; rồi tạo `agent_runs_one_active_per_task_uniq`. Down: `DROP INDEX IF EXISTS` | Thêm (additive), fail closed |

**Kiểm tra bắt buộc trước bước 1** (operator chạy trên DB production, chỉ đọc). Kết quả phải là `0`; khác `0` thì **dừng release** và báo Claude/Owner, không tự sửa dữ liệu:

```sql
SELECT count(*) FROM (SELECT task_id FROM agent_runs WHERE status IN ('QUEUED','RUNNING') GROUP BY task_id HAVING count(*) > 1) d;
```

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `09:00` ngày 22/12/2026, lô đầu tiên trong ngày. Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]` trước khi migrate.
- **Rollback app nhưng giữ index 0050:** bản 0.9.2 không biết mã `task_run_active`. Khi dispatch trùng, nó nhận lỗi 23505 và trả 500 thay vì 409. Hệ quả vẫn là chặn (fail closed), dữ liệu không hỏng. Không chạy migrate down.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 9e700640ccded8fcbed854a612f289a4ddd1b4ba (api: ghcr.io/residoken-wq/aidevteam-api@sha256:c3ed36bd158e5fbe8386f5d59908cd5731c71ad7ddd8f6391a5b972879ae9909; web: ghcr.io/residoken-wq/aidevteam-web@sha256:67d4d14fcbe8283b2a73d21f0276b407e2fa0b78a28702d0bdfda9e4dff92496): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749
```
