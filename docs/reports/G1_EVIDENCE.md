# Gate G1 (multi-org, giai đoạn MO-1): bằng chứng

- **Trạng thái:** `G1 PASSED` — Owner ký ngày 23/12/2026 (D-2026-12-23-04). Claude soạn tài liệu; approval là quyết định của Owner trong DECISION_LOG, không phải tài liệu này.
- **Định nghĩa G1** (kế hoạch v1.1 §3, sửa theo D-2026-12-23-01..03): T01–T09 pass bằng integration test trên CI với 2 org giả; Owner review từng PR. T14 chuyển sang gate trước khi bật MO-12.
- **Nguồn nghĩa T-ID:** UAT v1.0 `SOURCE_MISSING`. T03–T07 và T09 lấy theo cột "Test (UAT v1.0)" của kế hoạch v1.1 và mục test của ADR-009..011. T01, T02, T08 theo D-2026-12-23-03.

## 1. Lượt CI làm bằng chứng

| Trường | Giá trị |
|---|---|
| Commit | `9bb44de295d4317bd6ce2dcaa1ff5b12f7de7a43` (`main` sau #366) |
| Workflow run | `ci` 51293008924, `completed / success` (GitHub API) |
| Bước | "Integration tests (PostgreSQL)" (`pnpm test:integration`, PostgreSQL 16, DB `aidevteam_test`): `success` |
| Dữ liệu | Harness 2 org giả `Alpha`/`Beta` (slug và provider trùng nhau), không có dữ liệu thật |

Test file viết tắt: **MOR** = `apps/api/test/integration/multi-org-regression.test.ts`; **RC** = `apps/api/test/integration/runner-credentials.test.ts`; **PSR** = `apps/api/test/integration/provider-secret-resolver.test.ts`; **OB** = `apps/api/test/integration/org-budgets.test.ts`; **OGI** = `apps/api/test/integration/org-github-installations.test.ts`; **OTZ** = `apps/api/test/integration/org-timezone.test.ts`; **CFK** = `packages/db/test/integration/org-composite-fks-migration.test.ts`; **M08** = `packages/db/test/integration/mo08-predeploy-check.test.ts`.

## 2. Ma trận

| T-ID | Hành vi bắt buộc (nguồn) | Test | Trạng thái |
|---|---|---|---|
| T01 | Hai org tồn tại song song, dữ liệu cơ bản (project, task, run, ngân sách, installation) của org này không đọc/ghi được từ org kia (D-2026-12-23-03) | MOR: toàn bộ 17+ ca chạy trên 2 org Alpha/Beta; meta-test P10-02A (mọi operation trong `API_OPERATIONS` có ca cách ly cross-org) | COVERED |
| T02 | Composite FK theo org chặn tham chiếu chéo org (MO-08, ADR-009) | MOR "MO-08: Task in Alpha referencing Beta epic or sprint fails…", ca `task_pull_requests`, `worker_instances`→`runner_credentials`, `support_kb_edit_proposals`; CFK "blocks cross-org references on all 6 new composite FKs", "applies 0055 up → down → up", "fails clearly … pre-existing cross-org data"; M08 (truy vấn kiểm trước deploy ở 0050 và 0054) | COVERED |
| T03 | Webhook định tuyến theo installation đã đăng ký; installation lạ bị bỏ qua; repo của org khác không link được; cooldown sync tách org (ADR-011) | MOR "MO-07: Webhook from Alpha installation routes to Alpha only", "Unregistered installation webhook is ignored", "Alpha repo sync does not touch Beta"; OGI "routes webhooks by installation_id, ignores unknown/revoked", "rejects linking a repo whose installation belongs to another org", "isolates repo sync cooldown and lock per org" | COVERED |
| T04 | Runner org A không claim được run org B; callback chéo org → 404 **và có audit**; 2 org trùng slug worker không ảnh hưởng nhau (ADR-009 §5) | MOR "Alpha runner credential cannot claim Beta run", "Alpha callbacks (claim, stop, heartbeat, complete, repoToken, proposePatch, pullRequest) on Beta run/instance return 404 … and write org-Alpha audit without Beta data or tokens" (#366); RC "returns 404 on cross-org callbacks", "keeps two orgs with identical worker slugs completely isolated" | COVERED |
| T05 | Key theo org: account org khác hoặc ref ngoài allowlist → fail closed; org khác mặc định không fallback key mặc định; không log key hay đường dẫn (ADR-010) | PSR "fails closed when org A's account is passed on an org B run", "rejects refs outside anthropic allowlist", "never falls back for non-default org", "never leaks fake key values or full env:/file: refs in logger or audit_events across error branches (T05)" (#366); MOR "MO-06: Alpha cannot resolve key using Beta's…", "MO-06b: Org API returns secretRefStatus only" | COVERED |
| T06 | Org A gần hạn mức không chặn org B cùng provider/account slug (ADR-010) | OB "T06: org A near its org/account limit does NOT block org B"; MOR "MO-05: Alpha spending does not reduce Beta" | COVERED |
| T07 | Giữ chỗ ngân sách đồng thời không vượt hạn mức; idempotency (ADR-010) | OB "T07: >= 5 concurrent reservations … duplicate idempotency key reserves once"; MOR "Concurrent budget reservations across Alpha and Beta" | COVERED |
| T08 | Credential runner: thu hồi/hết hạn → 401 ngay; thu hồi khi đang giữ lease → không hoàn tất được, lease hết hạn qua reaper; cap 2/org, 3/VPS; token chung chỉ chạy khi có `WORKER_API_LEGACY_TOKEN_ORG` (D-2026-12-23-03, ADR-009 §5) | MOR "Revoked or expired runner credential gets 401 immediately", "Org concurrency cap (2) and VPS global cap (3)", "Legacy shared token without WORKER_API_LEGACY_TOKEN_ORG returns 401"; RC "rejects revoked or expired credentials", "returns 401 and blocks completion when credential is revoked mid-lease, then lets lease expire via reaper" (#366), "enforces per-org cap (2) and global VPS cap (3)", "fails closed (401)…", "binds the legacy shared token…" | COVERED |
| T09 | Ranh giới tháng của ngân sách và usage theo timezone của org (MO-09) | OB "T09: respects org_budgets.timezone at month boundaries"; OTZ "inherits org timezone in setOrgBudget", "slices usage analytics…", "slices release calendar…" | COVERED |
| T14 | Gateway REST: thiếu scope → 403, `orgId` giả bị bỏ qua/từ chối (ADR-012) | — | **Ngoài G1** (D-2026-12-23-01) |

Kiểm chứng test có tác dụng (mutation, chạy local bởi agy1 trên PostgreSQL thật, đã hoàn nguyên):
- P10-02B (#357): bỏ điều kiện org ở 5 nhóm MO-04..08 → test tương ứng đỏ.
- G1-T1 (#366): bỏ `writeAudit` khi từ chối chéo org, bỏ `AND org_id = $2` trong resolver, bỏ kiểm `revoked_at` → test tương ứng đỏ.

## 3. PR thuộc G1 và người review

| PR | Task | Người merge |
|---|---|---|
| #342, #343, #344 | MO-04, MO-05, MO-06 | Owner, hoặc Claude theo lệnh merge của Owner cho từng PR (#344) |
| #351 | MO-07 | Owner |
| #352, #353, #355 | MO-06b, MO-08, MO-09 | Claude, trong khung tự điều phối Owner cho phép đêm 22/12 (CI xanh). **Owner chưa review từng PR** |
| #357 | P10-02B | Claude (đêm 22/12) |
| #366 | G1-T1 | Owner |

G1 yêu cầu "Owner review từng PR": Owner chấp nhận #352, #353, #355, #357 như đã merge (D-2026-12-23-04).

## 4. Giới hạn

- Bằng chứng là test trên DB test của CI, không phải môi trường đã deploy (theo D-2026-12-23-02).
- Production đang có **một** org thật. Trước khi onboard org thứ hai có run `remote_coding` hay provider account thật vẫn cần: G1 được ký, MO-10b (user riêng theo org trên VPS runner) và checklist onboarding (kế hoạch v1.1 §4.7).
- Ở VPS runner, worker vẫn thuộc nhóm `docker`, tương đương quyền root: tách user theo org (MO-10b) chưa cô lập hoàn toàn. Xem `docs/operations/RUNNER_PER_ORG.md` sau MO-10b.

## Owner cần kiểm tra

- [x] Chấp nhận #352, #353, #355, #357 (D-2026-12-23-04).
- [x] Ký G1 (D-2026-12-23-04).
- [ ] Trước khi onboard org thứ hai có run thật: MO-10b merge, quyết định mô hình Docker trên VPS runner, checklist onboarding §4.7.
