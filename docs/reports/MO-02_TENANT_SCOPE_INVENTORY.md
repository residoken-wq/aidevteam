# MO-02: Kiểm kê đường truy cập dữ liệu theo org (Tenant Scope Inventory)

- **Ngày kiểm kê:** 21/12/2026
- **Branch:** `ai/MO-02-tenant-query-inventory`
- **Công cụ tự động:** `scripts/tenant-scope/inventory.mjs` (chỉ đọc, không kết nối DB/mạng)
- **Kết quả quét SQL tự động:** **242** file TypeScript (`apps/api/src/**/*.ts`, `packages/*/src/**/*.ts`, bỏ qua file test), **360** câu SQL template literal; trong đó **100** câu không có `org_id` trực tiếp trong `WHERE`/`INSERT` và **79** câu không có cả điều kiện `org_id` lẫn `JOIN ... ON ... org_id`.

---

## Bảng A — Truy vấn SQL không có điều kiện `org_id` trực tiếp

> Ghi chú: Trong 100 câu được script đánh dấu `hasOrgIdCondition = false`, phần lớn thuộc 3 nhóm: (1) dùng `JOIN ... ON ... org_id` hoặc dynamic `WHERE` (`conditions = ["org_id = $1"]`) → **OK**; (2) truy vấn bảng toàn cục (auth, `orgs`, `platform_admins`, `rate_limit_hits`, CLI) hoặc worker nền quét hàng đợi → **GLOBAL — có lý do**; (3) thiếu cô lập tenant thực sự → **P0** hoặc **P1**.

### A.1. Các lỗi cô lập tenant (P0 / P1)

| File : Dòng | Bảng chính | Hiện trạng truy vấn | Mức | Lý do & Rủi ro |
|---|---|---|---|---|
| `apps/api/src/runs/run-queue.service.ts:155` | `agent_runs` | `SELECT ... FROM agent_runs r JOIN tasks t ... JOIN workers w ... WHERE r.status = 'QUEUED' AND r.available_at <= now() AND w.type = $1` | **P0 (F-01)** | Worker claim `QUEUED` run bất kỳ của mọi org theo `w.type`, không lọc `r.org_id` theo worker identity/org binding. |
| `apps/api/src/providers/budget.ts:71` | `provider_usage` | `SELECT COALESCE(SUM(...), 0) FROM provider_usage WHERE provider = $1 AND created_at >= ...` (lock `pg_advisory_xact_lock(hashtext('provider_budget:' || provider))`) | **P0 (E04)** | Tính tổng chi phí và giữ advisory lock toàn cục theo `provider`, không lọc/lock theo `org_id`. Một org dùng hết ngân sách sẽ chặn mọi org khác. |
| `apps/api/src/agent-monitor/agent-monitor.service.ts:59` | `worker_instances` | `SELECT count(*)::int FROM worker_instances WHERE stopped_at IS NULL AND last_heartbeat_at > ...` | **P1** | `worker_instances` không có `org_id`; API `/agent-monitor` trả về tổng số worker instance đang sống của toàn hệ thống cho từng org. |
| `apps/api/src/github/project-github.controller.ts:331` | `github_webhook_deliveries` | `SELECT max(received_at) AS last_webhook_at FROM github_webhook_deliveries` | **P1** | Endpoint theo project/org trả về thời điểm nhận webhook gần nhất của **toàn hệ thống** (rò rỉ hoạt động webhook của org khác). |
| `apps/api/src/github/installation-repo-sync.service.ts:201` | `audit_events` | `SELECT occurred_at FROM audit_events WHERE action = 'github.repos_synced' AND occurred_at > ...` | **P1** | Cooldown đồng bộ repo kiểm tra trên `audit_events` toàn cục (và lock `GITHUB_REPO_SYNC_LOCK_KEY` toàn cục); org A sync làm org B bị `429 sync_cooldown`. |
| `apps/api/src/tasks/task-dependencies.controller.ts:165` | `task_dependencies` | `WITH RECURSIVE path AS (... FROM task_dependencies WHERE project_id = $1 AND task_id = $2 ...)` | **P1** | Bảng `task_dependencies` có cột `org_id` nhưng truy vấn CTE chỉ lọc `project_id` (thiếu `org_id` defense-in-depth). |
| `apps/api/src/runs/run-queue.service.ts:56,70,83,123` | `worker_instances` | `INSERT/UPDATE/SELECT worker_instances WHERE id = $1` | **P1** | Bảng `worker_instances` thiếu `org_id`; không gắn worker instance với org sở hữu. |
| `apps/api/src/runs/run-queue.service.ts:134,179,195,241,350,686` | `agent_runs` | `SELECT/UPDATE agent_runs WHERE id = $1 ...` / `WHERE lease_owner = $1 ...` | **P1** | Thiếu `org_id` trên các thao tác lease/heartbeat/dead-letter/reap (defense-in-depth khi worker đã gắn org). |
| `apps/api/src/runs/worker-api.controller.ts:143` & `worker-run.service.ts:270,305` | `agent_runs` | `SELECT 1 FROM agent_runs WHERE id = $1 AND lease_owner = $2 AND claim_token = $3 AND status = 'RUNNING'` | **P1** | Kiểm tra quyền sở hữu run chỉ qua `claim_token` + `lease_owner`, chưa đối chiếu `org_id` của worker token. |
| `apps/api/src/providers/budget.ts:127,156` | `provider_usage` | `UPDATE provider_usage SET status = 'completed'|'failed' ... WHERE id = $1` | **P1** | Cập nhật bản ghi usage chỉ theo `id` (thiếu `AND org_id = $N` defense-in-depth). |
| `packages/worker-runtime/src/leases.ts:110` | `worktree_leases` | `UPDATE worktree_leases SET released_at = now() WHERE id = $1 AND released_at IS NULL` | **P1** | Release lease chỉ theo `id`, thiếu `org_id` (trong khi các hàm khác trong cùng file có JOIN `org_id`). |

### A.2. Truy vấn `GLOBAL — có lý do` và `OK` (đã xác minh)

| Nhóm / File tiêu biểu | Bảng | Phân loại | Lý do |
|---|---|---|---|
| `apps/api/src/auth/auth.service.ts:53,85,120`, `org/members.controller.ts:127` | `oauth_login_states`, `users`, `sessions` | **GLOBAL — có lý do** | Định danh người dùng GitHub và phiên đăng nhập toàn cục (một user có thể thuộc nhiều org). |
| `apps/api/src/platform/platform-orgs.controller.ts:44..115` | `orgs` | **GLOBAL — có lý do** | API Platform Admin quản lý danh sách/tạo/lưu trữ các `orgs`. |
| `apps/api/src/rate-limit.ts:28` | `rate_limit_hits` | **GLOBAL — có lý do** | Rate limit theo `scope` + `bucket` (IP/key) ở tầng gateway. |
| `apps/api/src/notifications/notification-outbox.service.ts:111,128,185,217` | `notification_outbox` | **GLOBAL — có lý do** | Worker outbox nền claim theo `state = 'pending'` trên toàn bảng; mỗi bản ghi mang `org_id` riêng khi xử lý. |
| `apps/api/src/notifications/rules/notification-rules.service.ts:84` | `orgs` | **GLOBAL — có lý do** | Scheduler quét danh sách `orgs` chưa archive rồi gọi `evaluateOrg(org, now)` tách biệt từng org. |
| `apps/api/src/github/pr-review/pr-review.service.ts:218,233,477,581` | `pr_reviews` | **GLOBAL — có lý do** | Worker nền claim hàng đợi `pr_reviews` (`status = 'queued'`) và cập nhật theo `id` (cần bổ sung `AND org_id` khi update nếu siết chặt). |
| `apps/api/src/release-approvals/approval-verify.service.ts:144,160,215,253,383,450` | `release_approval_verifications`, `github_repositories`, `project_repositories` | **GLOBAL — có lý do** | Worker nền xác minh comment `/approve-*` từ webhook delivery, ánh xạ `repo_id` → `(org_id, project_id)` qua `project_repositories`. |
| `apps/api/src/github/sync/sync.service.ts:73..163`, `upserts.ts:32..205`, `webhook.service.ts:143,163`, `reconcile/reconcile.service.ts:99` | `github_webhook_deliveries`, `github_repositories`, `github_pull_requests`, `github_issues`, `github_check_runs`, `github_commit_statuses` | **GLOBAL — có lý do (chờ MO tách installation)** | Bảng sync cache GitHub hiện dùng chung theo `installation_id` / `repo_id` (xem mục F-02 ở Bảng B). |
| `packages/db/src/admin.ts`, `seed.ts`, `support-retention.ts` | `users`, `role_bindings`, `github_*`, `support_tickets` | **GLOBAL — có lý do** | CLI quản trị DB, seed dữ liệu giả, và job dọn dữ liệu quá hạn theo lô có `org_id` trong payload audit. |
| `apps/api/src/approvals/approvals.controller.ts:107`, `audit/audit.controller.ts:107`, `portfolio/portfolio.service.ts:112`, `usage-analytics/usage-analytics.service.ts:106,113,120` | `release_approvals`, `audit_events`, `projects`, `provider_usage` | **OK** | Dùng dynamic `WHERE` (`conditions = ["org_id = $1"]`, `MONTH_FILTER_SQL` có `org_id = $1`). |
| Các truy vấn có `hasOrgIdJoin = true` (21 câu: `epics`, `milestones`, `sprints`, `workers`, `tasks`, `support_*`, `leases.ts:133,174`, …) | Nhiều bảng | **OK** | Đã lọc `org_id` trong `WHERE` và/hoặc `JOIN ... ON ... org_id`. |

---

## Bảng B — Đường truy cập không phải SQL thuần

| Thành phần / Đường truy cập | File chính | Cơ chế hiện tại | Mức | Rủi ro & Ghi chú |
|---|---|---|---|---|
| **Worker API** (`register`, `heartbeat`, `stop`, `claim`, `complete`, `repoToken`, `proposePatch`, `pullRequest`) | `apps/api/src/runs/worker-api.controller.ts:212` (`authorize`) | Xác thực bằng `WORKER_API_TOKEN_SHA256` chung toàn hệ thống (`@Public()`, không session). | **P0 (F-01)** | Token worker không gắn với `org_id`; một runner compromised có thể claim hoặc tương tác với run của mọi org. |
| **Cấu hình GitHub App dùng chung** | `apps/api/src/config.ts:490,662`, `apps/api/src/worker-config.ts:101,435` | `GITHUB_APP_INSTALLATION_ID` là một số nguyên đơn lẻ cho toàn instance API và worker. | **P0 (F-02)** | Không hỗ trợ mỗi org/project dùng GitHub App installation riêng; mọi org chia sẻ chung một installation token và scope repo. |
| **Webhook GitHub** | `apps/api/src/github/webhook.controller.ts`, `webhook.service.ts` | Endpoint `POST /webhooks/github` xác minh HMAC bằng `GITHUB_WEBHOOK_SECRET` chung, lưu `installation_id` không có `org_id`. | **P1** | Payload webhook được lưu chung; nếu nhiều org gắn cùng repo hoặc đổi installation, cần ánh xạ rõ `installation_id` ↔ `org_id`. |
| **Cron / Worker nền (`setInterval` / poll)** | `run-worker.service.ts:34`, `worker-process.ts:67,74`, `notifier-main.ts:79`, `notification-rules.service.ts`, `reconcile.service.ts`, `approval-verify.service.ts`, `pr-review.service.ts`, `support-retention.ts` | Vòng lặp nền chạy toàn cục trong process API/worker/notifier. | **P1 / GLOBAL** | `run-worker.service.ts` / `worker-process.ts` claim run không phân biệt org (liên quan F-01). `notification-rules` và `support-retention` lặp an toàn theo từng org. |
| **Notification Outbox & Dedupe** | `apps/api/src/notifications/notification-outbox.service.ts`, `outbox.ts`, migration `0037` | `notification_outbox_dedupe_key_uniq` là unique index toàn cục trên `(dedupe_key)`, nhưng giá trị khoá đã chứa `org.id` (`buildRunAlertDedupeKey(org.id, …)`, `buildDailyDigestDedupeKey(org.id, …)` trong `notification-rules.service.ts:153,236`). | **P2** | Không có va chạm thật giữa các org với cách sinh khoá hiện tại. Đổi index sang `(org_id, dedupe_key)` chỉ là phòng thủ thêm (Claude QA hạ từ P1 xuống P2). |
| **Export / Download** | `apps/api/src/release-calendar/approval-receipts-export.controller.ts` | `GET /approvals/receipts/export` lấy `orgId` từ `getOrg(req)` (session), yêu cầu `audit:read`. | **OK** | Đã cô lập theo session `org_id`. |
| **Dashboard & Usage Analytics** | `apps/api/src/dashboard/dashboard.controller.ts`, `usage-analytics/usage-analytics.service.ts` | Lấy `orgId` từ `getOrg(req)`, lọc `org_id = $1` ở mọi truy vấn. | **OK** | Đã cô lập theo session `org_id` (ngoại trừ `agent-monitor.service.ts:59` đã nêu ở Bảng A). |
| **Admin CLI** | `packages/db/src/admin.ts`, `allowlist.ts`, `support-retention.ts` | CLI chạy trực tiếp với `DATABASE_URL`; thao tác org nhận `<org_slug>`. | **GLOBAL — operator CLI** | Đúng thiết kế công cụ vận hành hệ thống. |

---

## Bảng C — Khoảng trống schema (`packages/db/migrations/*.up.sql`)

### C.1. Bảng có `org_id` nhưng thiếu composite FK `(..., org_id)` tới bảng cha

| Bảng | Migration | FK hiện tại | Thiếu sót & Tác động |
|---|---|---|---|
| `support_kb_edit_proposals` | `0049_support_kb_edit_proposals.up.sql` | `document_id REFERENCES support_kb_documents(id)` | **P1:** FK chỉ trỏ `id`, không ràng buộc `org_id` giữa proposal và document (khác với `product_id, org_id` và `ticket_id, org_id` trong cùng bảng). |
| `tasks` | `0009_tasks.up.sql` | `(epic_id, project_id) -> epics(id, project_id)`, `(sprint_id, project_id) -> sprints(id, project_id)` | **P2 (defense-in-depth):** Thiếu `org_id` trong FK (dù `projects` đã khóa `(project_id, org_id)`). |
| `epics` | `0013_planning.up.sql` | `(milestone_id, project_id) -> milestones(id, project_id)` | **P2 (defense-in-depth):** Thiếu `org_id` trong FK tới `milestones`. |
| `task_pull_requests` | `0027_task_pull_requests.up.sql` | `(project_id, repo_id) -> project_repositories(project_id, repo_id)` | **P2 (defense-in-depth):** Thiếu `org_id` trong FK tới `project_repositories`. |

### C.2. Bảng có `org_id` nhưng thiếu `UNIQUE (id, org_id)`

- **Bảng cha đang bị tham chiếu:** `support_kb_documents` (`0040`) — cần `UNIQUE (id, org_id)` để `support_kb_edit_proposals` (`0049`) trỏ composite FK `(document_id, org_id)`.
- **Bảng có `(id, project_id, org_id)` nhưng chưa có `(id, org_id)`:** `release_manifests` (`0031`), `hotfixes` (`0034`).
- **Các bảng lá có `id` và `org_id` chưa có `UNIQUE (id, org_id)`:** `role_bindings` (`0001`), `audit_events` (`0001`), `release_approvals` (`0001`), `task_comments` (`0017`), `worktree_leases` (`0019`), `provider_usage` (`0022`), `fix_loop_escalations` (`0030`), `release_approval_verifications` (`0032`), `release_trains` (`0033`), `hotfix_events` (`0034`), `notification_outbox` (`0035`), `support_product_releases` (`0039`), `support_tenants` (`0039`), `support_messages` (`0039`), `support_ticket_task_links` (`0043`), `support_ticket_severity_decisions` (`0044`), `run_patch_proposals` (`0047`), `support_ticket_duplicate_links` (`0048`), `support_kb_edit_proposals` (`0049`).

### C.3. Bảng thuộc tenant / ảnh hưởng cô lập tenant nhưng thiếu `org_id`

| Bảng | Migration | Hiện trạng | Ghi chú |
|---|---|---|---|
| `worker_instances` | `0020_worker_leases.up.sql` | Chỉ có `(id, label, max_concurrency, started_at, last_heartbeat_at, stopped_at)` | **P0 (F-01):** Cần bổ sung `org_id` (hoặc bảng ánh xạ worker token ↔ `org_id`) để worker chỉ claim và hiển thị monitor trong phạm vi org. |
| `github_webhook_deliveries` | `0024_github_webhook_deliveries.up.sql` | Chỉ có `installation_id`, `hook_id`, không có `org_id` | **P1:** Cần gắn `org_id` theo `installation_id` (sau khi tách installation theo org) để lọc `last_webhook_at` theo org. |
| `github_repositories`, `github_pull_requests`, `github_issues`, `github_check_runs`, `github_commit_statuses` | `0025_github_sync.up.sql` | Cache GitHub dùng chung theo `installation_id` / `repo_id`, liên kết org qua `project_repositories` | **P1 (liên quan F-02):** Cần đánh giá việc gắn `org_id` hoặc tách bảng `github_installations` theo org khi triển khai multi-org GitHub App. |

---

## Đề xuất task sửa (ánh xạ theo plan v1.1, PR #330)

> Claude QA sửa lại bảng này cho khớp số hiệu task trong `docs/architecture/proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md`. Thứ tự P0 theo D-2026-12-21-19: F-01 → E04 → F-03 → F-02 → composite FK → timezone.

| Task plan v1.1 | Hạng mục từ kiểm kê này | Mức |
|---|---|---|
| **MO-04** Worker identity gắn org (F-01) | `worker_instances` thêm `org_id` hoặc bảng credential runner theo org; token Worker API gắn org; `RunQueue.claim()` lọc `r.org_id`; các truy vấn lease/heartbeat/complete/dead-letter/reap trong `run-queue.service.ts`, `worker-api.controller.ts:143`, `worker-run.service.ts:270,305` thêm `org_id`; `agent-monitor.service.ts:59` đếm theo org; `run-worker.service.ts`/`worker-process.ts` | P0 |
| **MO-05** Ngân sách theo org/account (E04) | `budget.ts:67-83` lock `provider_budget:<org>:<account>` và `SUM … WHERE org_id`; `budget.ts:127,156` thêm `AND org_id` | P0 |
| **MO-06** Resolver `secret_ref` provider (F-03) | Ngoài phạm vi kiểm kê SQL này; xem plan v1.1 mục 1.2 | P0 |
| **MO-07** GitHub installation theo org (F-02) | `GITHUB_APP_INSTALLATION_ID` (`config.ts:490`, `worker-config.ts`) → ánh xạ theo org; `github_webhook_deliveries` và cache `github_*` gắn org qua installation; `project-github.controller.ts:331` lọc theo org; cooldown/lock ở `installation-repo-sync.service.ts:201` theo org; `reconcile.service.ts` | P0 (khi có org thứ 2 dùng GitHub) / P1 |
| **MO-08** Composite FK và unique theo org | Bảng C.1, C.2: `support_kb_documents` `UNIQUE (id, org_id)` + FK `(document_id, org_id)` ở `support_kb_edit_proposals`; FK có `org_id` cho `tasks`/`epics`/`task_pull_requests`; `UNIQUE (id, org_id)` cho các bảng lá được tham chiếu; thêm `org_id` vào CTE `task-dependencies.controller.ts:165`, `leases.ts:110`, update ở `pr-review.service.ts`; (P2) index dedupe `(org_id, dedupe_key)` | P1 |
| **MO-09** Timezone theo org | Ngoài phạm vi kiểm kê này (F-04) | P1 |
| **Gate G1** (đề xuất bổ sung) | Đưa `scripts/tenant-scope/inventory.mjs` vào CI với allowlist các câu `GLOBAL` đã duyệt, fail khi có truy vấn mới thiếu `org_id` (chạm `.github`/`package.json` → Owner) | P1 |
