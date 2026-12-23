# Release 0.11.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.11.0` | — |
| Thời điểm production dự kiến | Khung `09:00` ngày 2026-12-23 (Asia/Ho_Chi_Minh); deploy sớm nhất 08:45 | Owner yêu cầu trong phiên 23/12/2026 ("chuẩn bị deploy khung 9:00") |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `ae2352ce99cf3785d034423a4377f620badfb15e` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:5b050d334753ca1ff0deed258a47bb429d7755fa2f31df6f0b21f56d78db3e18` | build-image run 51225147230 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:5b538116b51688afc67cbd1f0b13b37df32062ee62edb6bc3dac715e9f8a3b19` | build-image run 51225147230 |
| `pipeline_run_id` | `51225147203` (ci) · `51225147230` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `cb775a792a676cbc62a4172dc84064382022445c` (`cb775a7`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:90153ca06a78d35f9662617466e4de3025c5ea9bde1238c4bb18293fea271d1f`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:124091637f684b94bee40205a5a43b391cea13c15ed7507f5be311d85c57e4db` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `cb775a7`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Credential runner theo org** (#342, MO-04) | Migration 0051 `runner_credentials`; Worker API nhận token theo org, cô lập claim theo org; giới hạn đồng thời toàn cục `RUNNER_GLOBAL_MAX_CONCURRENCY` (mặc định 3) | Token chung cũ chỉ chạy khi đặt `WORKER_API_LEGACY_TOKEN_ORG` (mục 6.2) |
| **Ngân sách theo org/tài khoản** (#343, MO-05) | Migration 0052; lời gọi Claude bị chặn `org_budget_not_configured` nếu org không có ngân sách | Org hiện tại dùng ngân sách env cũ chỉ khi đặt `DEFAULT_BUDGET_ORG` (mục 6.2) |
| **Key Anthropic theo org** (#344 MO-06, #352 MO-06b) | `secret_ref` theo allowlist `env:`/`file:`; migration 0054 cho phép `secret_ref` NULL; API chỉ trả `secretRefStatus`, không trả giá trị ref; CLI `provider secret-ref set\|clear` | Org mặc định dùng key fallback (có audit `provider.key_fallback_used`) |
| **GitHub App installation theo org** (#351, MO-07) | Migration 0053 `org_github_installations`; webhook của installation lạ bị bỏ qua và ghi audit | **Phải** đặt `GITHUB_APP_INSTALLATION_ORG`, nếu không comment `/approve-*` không được backend ghi nhận (mục 6.2) |
| **FK composite theo org** (#353, MO-08) | Migration 0055: 6 FK `(org_id, id)` tạo `NOT VALID`, đếm vi phạm rồi `VALIDATE`; thêm điều kiện `org_id` vào truy vấn task dependency, lease, PR review | **Fail closed** nếu dữ liệu cũ lệch org: chạy truy vấn 6.1 trước |
| **Timezone theo org** (#355 MO-09, #360 MO-09B) | Migration 0056 `orgs.timezone` mặc định `Asia/Ho_Chi_Minh`; usage, lịch release, ngân sách, thông báo và giao diện web hiển thị theo timezone của org | Giá trị mặc định giữ nguyên hành vi cũ |
| **Runner theo org trên VPS runner** (#354, MO-10) | `deploy/runner/`: unit systemd `aidevteam-remote-worker@.service`, `add-org-runner.sh`, `preflight.sh --org`, `measure-concurrency.sh` | **Không** cài lên VPS production; chỉ dùng khi operator thêm org runner. Image api/web không đổi vì phần này |
| Khác (không đổi hành vi production) | ADR-009..014 và quyết định (#332, #341, #345–#348, #350); spike Agent SDK với proxy giả (#349); policy khung 2 `17:00` (#339, đã có hiệu lực); test cô lập 2 org (#357); ổn định test (#359); hồ sơ 0.10 (#338, #340); backlog (#356, #361); checklist deploy (#358) | Không ảnh hưởng hành vi |

- **Có 6 migration** (0051–0056): 3 bảng mới, 1 cột mới có mặc định, 1 nới `NOT NULL`, 1 thay FK. Không xoá cột, không sửa dữ liệu.
- **Không** có cờ tính năng mới. Có 3 biến cấu hình mới (không chứa secret) ở mục 6.2.
- **Không** có quyền RBAC mới.

## 3. PR merge từ `cb775a7` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #332 | 2026-12-21 | docs(architecture): propose ADR-009..012 for multi-org [MO-01] |
| #338 | 2026-12-21 | docs(release): 0.10.0 dossier for the 09:00 train on 2026-12-22 [REL-0100] |
| #339 | 2026-12-22 | chore(policy): move second release train window from 14:00 to 17:00 [OPS-W17] |
| #340 | 2026-12-22 | docs(release): 0.10.0 post-release report and approval record [REL-0100] |
| #341 | 2026-12-22 | docs(adr): mark ADR-009..012 as accepted [DOC-ADR-ACC] |
| #342 | 2026-12-22 | feat(api,db): per-org runner credentials and worker isolation [MO-04] |
| #343 | 2026-12-22 | feat(api,db): per-org and per-account provider budgets [MO-05] |
| #344 | 2026-12-22 | feat(api): per-org Anthropic secret_ref resolver [MO-06] |
| #345 | 2026-12-22 | docs(arch): agent chat and Agent SDK worker analysis [AGT-01] |
| #346 | 2026-12-22 | docs(governance): record D-2026-12-22-03/04 [AGT-02] |
| #347 | 2026-12-22 | docs(arch): ADR-013 Agent SDK worker, ADR-014 agent chat [AGT-03] |
| #348 | 2026-12-22 | docs(arch): ADR-013/014 accepted, D-2026-12-22-05 [AGT-04] |
| #349 | 2026-12-22 | chore(spike): verify Agent SDK via fake local proxy [SDK-0] |
| #350 | 2026-12-22 | docs(adr): amend ADR-013 with SDK-0 spike findings [SDK-0] |
| #351 | 2026-12-22 | feat(github): per-org GitHub App installations [MO-07] |
| #352 | 2026-12-22 | feat(providers): operator-only secret_ref with status in API [MO-06b] |
| #353 | 2026-12-22 | feat(db): org-scoped composite FKs and org_id query guards [MO-08] |
| #354 | 2026-12-23 | feat(deploy): per-org runner instances on the runner VPS [MO-10] |
| #355 | 2026-12-22 | feat(orgs): per-org timezone for usage, calendar, budget, notifications [MO-09] |
| #356 | 2026-12-22 | docs(backlog): record MO-04..MO-09 merges and MO-10 PR [DOC-BL24] |
| #357 | 2026-12-22 | test(api): multi-org isolation regression suite for MO-04..MO-08 [P10-02B] |
| #358 | 2026-12-23 | docs(ops): multi-org deploy checklist for MO-04..MO-09 [DOC-MO] |
| #359 | 2026-12-22 | test(qa): widen health migration timeout and pair e2e waits with actions [QA-02] |
| #360 | 2026-12-22 | feat(web): display times in the active org's timezone [MO-09B] |
| #361 | 2026-12-22 | docs(backlog): record MO-09B, P10-02B and QA-02 merges [DOC-BL25] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 51225147203 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 51225147230 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0051_runner_credentials` | Bảng credential runner theo org (chỉ lưu hash token) | Thêm |
| `0052_org_budgets` | Bảng ngân sách theo org / tài khoản provider | Thêm |
| `0053_org_github_installations` | Bảng ánh xạ GitHub App installation → org | Thêm |
| `0054_provider_secret_ref_nullable` | `provider_accounts.secret_ref` cho phép NULL. Down fail nếu đã có NULL (cố ý) | Nới ràng buộc |
| `0055_org_composite_fks` | 6 UNIQUE `(org_id, id)` ở bảng cha; 6 FK composite `NOT VALID` → kiểm đếm → `VALIDATE`; bỏ FK hẹp cũ, giữ hành vi `ON DELETE` | Thay FK, **fail closed** |
| `0056_org_timezone` | `orgs.timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'` + CHECK định dạng | Thêm cột có mặc định |

Cả 6 migration có `down`; CI chạy test `up → down → up` và test riêng cho từng migration. Trên production **không** chạy `migrate down` (mục 7).

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `09:00` ngày 23/12/2026, lô đầu tiên trong ngày. Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]` trước khi migrate.
- Chi tiết đầy đủ: `docs/operations/MULTI_ORG_DEPLOY_CHECKLIST.md` (#358).
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

### 6.1 Kiểm tra dữ liệu production **trước bước 1** (operator, chỉ SELECT)

Kết quả phải là `0`. Khác `0` thì **dừng release**, báo Claude/Owner, không tự sửa dữ liệu:

```sql
-- secret_ref trùng (0054 / MO-06)
SELECT count(*) FROM (
  SELECT secret_ref FROM provider_accounts
   WHERE secret_ref IS NOT NULL
   GROUP BY secret_ref HAVING count(*) > 1) d;
```

Chạy thêm `docs/operations/MO-08_PREDEPLOY_CHECK.sql`: mọi dòng `violating_rows` phải là `0` (nếu không, migration 0055 tự fail an toàn nhưng lượt deploy hỏng ở `[5/8]`).

### 6.2 Biến cấu hình `app.env` (đặt **trước bước 3**, không chứa secret)

| Biến | Giá trị | Thiếu thì sao |
|---|---|---|
| `GITHUB_APP_INSTALLATION_ORG` | slug org production hiện tại | Webhook của installation hiện có bị bỏ qua, **kể cả comment `/approve-uat`** sau deploy |
| `DEFAULT_BUDGET_ORG` | slug org production hiện tại | Mọi lời gọi Claude (Manager, coding, review) bị từ chối `org_budget_not_configured` |
| `WORKER_API_LEGACY_TOKEN_ORG` | slug org production hiện tại (vì `WORKER_API_ENABLED` đang bật và runner còn dùng token chung) | Runner D-6 nhận 401, không claim được run; D4 của bước 3 fail |

Slug phải khớp `^[a-z0-9][a-z0-9-]{1,62}$`. Sai định dạng thì api không khởi động: health check fail và `deploy.sh` tự quay về bản trước. Thêm 3 biến **không** đổi danh sách cờ ở A5 và ở `[3/8]`.

### 6.3 Đầu vào bước 1 (`release-prepare.sh`)

| Tham số | Giá trị |
|---|---|
| `--manifest-path` | `docs/releases/0.11/manifest.json` |
| `--manifest-sha256` | `00e751e8c88e99ef5f47d7fbad455c30ab695ef30b514dbca47ef009de06b2fd` (blob trong git, LF) |
| `--release-sh-sha256` | `5a149ee0541f37da373e20d37aa1410428602c8adb39f8153ec99c2d4f4c2dfb` (không đổi so với 0.10.0) |
| `--manifest-digest` | `sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57` |
| `--expected-flags` | `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (như 0.10.0; Owner xác nhận) |
| `--prev-env` | `/etc/aidevteam/release-0.10.0.env` |
| `--not-before` | `"2026-12-23 08:45"` |

Script deploy ở A2 (`deploy.sh`, `compose.yaml`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh`) **không** đổi từ `cb775a7`; chỉ `deploy/runner/` đổi (không cài lên VPS production).

### 6.4 Sau deploy (operator, có audit)

1. `github installation add <org_slug> <installation_id> <account_login> <github_user_id>` rồi `github installation list <org_slug>`.
2. `budget org list`; đặt hạn mức riêng nếu cần: `budget org set <org_slug> anthropic <usd> <github_user_id>`.
3. `org timezone show <org_slug>` → `Asia/Ho_Chi_Minh`.
4. Comment `/approve-uat sha256:<digest>` → Approval Center thấy biên nhận. Không thấy: kiểm `GITHUB_APP_INSTALLATION_ORG` và audit `github.webhook_unknown_installation`.

### 6.5 Rollback app nhưng giữ migration

Dự kiến bản 0.10.0 chạy được trên schema 0056 vì không đọc các bảng/cột mới (`UNVERIFIED`: chưa chạy thử 0.10.0 trên schema 0056). FK composite (0055) chặt hơn FK cũ và chỉ từ chối dữ liệu lệch org (fail closed). Sau rollback, nếu đã có `secret_ref` NULL thì bản 0.10.0 coi provider đó là chưa cấu hình key. Không chạy `migrate down`.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về cb775a792a676cbc62a4172dc84064382022445c (api: ghcr.io/residoken-wq/aidevteam-api@sha256:90153ca06a78d35f9662617466e4de3025c5ea9bde1238c4bb18293fea271d1f; web: ghcr.io/residoken-wq/aidevteam-web@sha256:124091637f684b94bee40205a5a43b391cea13c15ed7507f5be311d85c57e4db): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:4c8392c5064a063ecfad28937d4bd8e844a7242cce7dfb5dbe446578efb89c57
```
