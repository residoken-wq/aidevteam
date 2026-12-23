# Kế hoạch nâng cấp đa tổ chức — bản điều chỉnh v1.1 (giữ hạ tầng hiện có)

> **Trạng thái:** PROPOSED. Owner đã quyết Q1–Q9 ngày 21/12/2026 (D-2026-12-21-17..26, mục 5); phần còn lại của tài liệu vẫn là đề xuất cho tới khi PR được merge.
> **Baseline:** `origin/main` @ `af1cc56` (21/12/2026).
> **Nguồn:** bản review "Architecture Review & Multi-Organization Upgrade Plan v1.0" do Owner cung cấp ngày 21/12/2026. Bản gốc **không** commit vào repo public. Tên tổ chức khách hàng, domain sản phẩm và ngân sách cụ thể được thay bằng "org pilot".
> **Người soạn:** Claude (AI). Mọi nhận định `[ĐÃ KIỂM]` là đọc code tĩnh, chưa chạy test hay xem môi trường live.

---

## 0. Kết luận

1. **Đồng ý hướng CONDITIONAL GO của v1.0.** Không viết lại Control Center; nâng cấp dần thành nền tảng đa tổ chức.
2. **Đổi thứ tự P0 theo bằng chứng code.** Lỗi tenant nặng nhất là Worker API dùng **token chung**, và lệnh claim **không lọc org** (F-01). Lỗi này nặng hơn lỗi gộp ngân sách (E04). F-01 phải sửa trước khi bất kỳ org thứ hai nào chạy run `remote_coding`.
3. **Giữ nguyên hai VPS (production và runner).** Thay "VM riêng cho mỗi org" của v1.0 bằng **một runner instance riêng cho mỗi org trên VPS runner hiện có**: container gVisor riêng, token gắn org, volume, network và cache riêng. Cách này chỉ dùng cho org nội bộ hoặc org đã đồng ý bằng văn bản. Org khách hàng bên ngoài cần runner riêng; đó là quyết định hạ tầng sau, ngoài phạm vi tài liệu này.
4. **Bỏ mốc "pilot 5 ngày".** Thay bằng 4 giai đoạn có gate. Hầu hết hạng mục P0 (migration, auth/RBAC, worker-runtime, config/secret) nằm trong danh sách Owner phải review theo `SELF_MERGE_POLICY.md`, nên tốc độ phụ thuộc lượt review, không phụ thuộc agent.
5. **Bổ sung cấu trúc quản lý vận hành đa org (mục 4).** Tách hai luồng: phát triển Control Center, và org dùng Control Center. Có thêm RACI, nhịp vận hành, quy trình sự cố tenant và checklist onboarding.

---

## 1. Đối chiếu v1.0 với code tại `af1cc56`

### 1.1 Các nhận định của v1.0

| ID v1.0 | v1.0 nói | Kiểm tại HEAD | Kết luận |
|---|---|---|---|
| E01 | Có nền multi-org; cần rà mọi đường truy cập | `workers` đã có `UNIQUE (id, org_id)` và FK `(project_id, org_id) → projects (id, org_id)` (migration 0006). Mẫu composite FK đã có, nhưng chưa rà mọi bảng | ĐÚNG MỘT PHẦN, cần kiểm kê (MO-02) |
| E03 | Coding adapter là Claude API, không phải Claude Code runtime | Đúng. Thêm: `claude-coding-adapter.ts:79` lấy key từ `config.claudeManager.apiKey`, **dùng chung key với Manager** | XÁC NHẬN; ADR-007 (nhiều key) chưa được thực thi cho đường coding |
| E04 | Ngân sách gộp theo provider, không theo org | `budget.ts:67-83`: lock `provider_budget:<provider>`, `SUM … WHERE provider = $1`, tháng cố định `Asia/Ho_Chi_Minh`. Hạn mức lấy từ **một** biến `CLAUDE_MANAGER_MONTHLY_BUDGET_USD`, dùng chung cho Manager và coding | XÁC NHẬN. Hiện là thiết kế "một quỹ chung cho cả instance": đúng khi chỉ có một quỹ, **sai** khi có hơn một org có ngân sách riêng |
| E05 | `provider_accounts` có `secret_ref` nhưng chưa chắc được dùng | Resolver `secret_ref` chỉ có cho CSKH (`support/secret-resolver.ts`, allowlist `env:AIDEV_SECRET_SUPPORT_*`, `file:/run/secrets/support-*`). Coding và Manager không resolve `provider_accounts.secret_ref` | XÁC NHẬN (F-03) |
| E06 | Chưa có MCP server | Không thấy MCP server nào trong `apps/` hay `packages/` | XÁC NHẬN |
| E07 | Remote worker có lease, claim token, worktree, sandbox | Đúng; xem thêm F-01 | XÁC NHẬN, nhưng thiếu ranh giới org |
| E08 | KI-001 branch protection chưa bật | **Đã lỗi thời.** Ruleset `main-protection` bật ngày 21/12 (bắt buộc check `ci` + `e2e`, strict, không bypass) | Cần cập nhật `KNOWN_ISSUES.md`; kiểm lại từng KI khác |
| E10 | Policy 2 khung 09:00/14:00 | Policy 1.0.3 đếm theo **project** (tối đa 2 lô/ngày/project). Một project chỉ chạy 1 lô/ngày thì cần policy 1.0.4 có override theo project | Cần Owner quyết |
| §8.4 | Sandbox: non-root, read-only, không docker socket… | `deploy/compose.runner.yaml` đã có `runtime: runsc` (gVisor), UID 10001, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `pids_limit`, `mem_limit`, `cpus` | Phần lớn **đã có**. Còn thiếu: tách workspace, network, credential và cache theo org |

### 1.2 Phát hiện mới (không có trong v1.0)

| ID | Mức | Phát hiện | Bằng chứng |
|---|---|---|---|
| **F-01** | **P0, nặng nhất** | Worker API xác thực bằng danh sách hash **token chung toàn hệ thống**. `worker_instances` không có `org_id`. Lệnh claim chọn run QUEUED **của mọi org**. Hệ quả: một runner bất kỳ nhận được mã nguồn, mô tả task và contract của mọi org | `worker-api.controller.ts:211-231` (`WORKER_API_TOKEN_SHA256`); migration `0020_worker_leases` (bảng `worker_instances`); `run-queue.service.ts:159` (`WHERE r.status = 'QUEUED' AND r.available_at <= now() AND w.type = $1`) |
| F-02 | P0 khi có org thứ 2 dùng GitHub | GitHub App dùng **một** installation cho cả instance, nên mọi org chung một installation và quyền repo | `config.ts:490` `GITHUB_APP_INSTALLATION_ID` |
| F-03 | P0 | Không có resolver `secret_ref` cho provider account. Key coding/Manager là một biến cấu hình chung | xem E05 |
| F-04 | P1 | Timezone `Asia/Ho_Chi_Minh` ghi cứng **18 chỗ trong 5 file**: budget, release-calendar, usage-analytics, notification rules, email template | `git grep` tại `af1cc56` |
| F-05 | P1 | Chưa có PostgreSQL RLS (không migration nào có `CREATE POLICY`) | `packages/db/migrations` |
| F-06 | Liên quan | Ràng buộc "1 run active mỗi task" (migration 0050, PR #327) đang chờ merge; là nền cho retry/recovery (ADT-015) | PR #327 |

**Mức độ hiện tại:** hệ thống thực tế đang chạy cho **một** chủ thể vận hành, nên F-01..F-03 **chưa** gây rò rỉ thật. Chúng trở thành lỗ hổng ngay khi onboard org thứ hai có run thật. Đây là lý do của gate G1 ở mục 3.

---

## 2. Ràng buộc: giữ nguyên hạ tầng

### 2.1 Hiện trạng

| Thành phần | Hiện có | Vai trò trong plan |
|---|---|---|
| VPS production | api, web, PostgreSQL, backup, release OPS-15. Cấu hình CPU/RAM: `CHƯA CẤU HÌNH` trong `ENVIRONMENT_INVENTORY.md` | **Control Plane dùng chung** cho mọi org. Không chạy code agent ở đây |
| VPS runner | Ubuntu 26.04, 4 vCPU, 16 GB, 250 GB (D-2026-12-21-16, UNVERIFIED) | **Execution Plane dùng chung**, chia theo org bằng runner instance riêng |
| GitHub | Pro, ruleset `main-protection`, ghcr.io | Giữ nguyên |

Không thêm Kubernetes, Redis, workflow engine, VPS mới hay tách microservice trong plan này.

### 2.2 Tính tải VPS runner (ước lượng, cần đo)

- Mặc định mỗi container runner: `RUNNER_CPUS=2.0`, `RUNNER_MEM_LIMIT=2g`.
- 4 vCPU cho phép khoảng **2 run thật chạy song song** (cài dependency, build, test đều nặng CPU). RAM 16 GB không phải nút thắt.
- Đĩa 250 GB: ước lượng 1–3 GB mỗi run (worktree + `node_modules`) cộng cache git theo org. Phải dọn workspace sau run, có bằng chứng.
- **Cap đã duyệt (D-2026-12-21-20):** tối đa **3** run đồng thời trên toàn VPS runner, mỗi org tối đa **2**. Đề xuất ban đầu của Claude là 2/1.
- **Hệ quả:** 3 container × `RUNNER_CPUS=2.0` = 6 vCPU trên máy 4 vCPU, tức chạy vượt CPU (oversubscription). Build/test sẽ chậm hơn khi đủ 3 run; RAM (3 × 2 GB) không thành vấn đề. MO-10 phải đo thời gian build/test khi 1, 2, 3 run và ghi bằng chứng. Nếu timeout tăng rõ rệt thì báo Owner để quyết lại (R-36).
- **Hệ quả cho org pilot có 5 agent:**
  - Không thể có 5 sandbox chạy cùng lúc.
  - Vai trò Manager, lập kế hoạch và review chỉ gọi API trên Control Plane, không chiếm runner.
  - Agent ở chế độ *assisted* (Claude Code Pro, Codex Pro, Gemini qua máy người dùng) cũng không chiếm runner.
  - Nếu hàng chờ thường xuyên dài thì đó là căn cứ để Owner quyết định thêm runner, không phải lý do nới giới hạn.

### 2.3 Điều chỉnh so với v1.0

| v1.0 | v1.1 (giữ hạ tầng) |
|---|---|
| Pool VM riêng cho mỗi org (§4.3, §10) | Mỗi org **một runner instance riêng** trên VPS runner, gồm: container gVisor; token gắn org; volume `/srv/runner/<org_slug>/`; Docker network riêng; cache git riêng; không chia sẻ `HOME` hay cache |
| Ước lượng hạ tầng 24–32 vCPU | 4 vCPU runner + VPS production hiện có. Năng lực bị giới hạn bằng admission control |
| Release executor riêng | Giữ OPS-15 3 bước, operator chạy tay, **chỉ cho chính Control Center**. Control Center **không** deploy sản phẩm của org khác ở giai đoạn này (giữ ràng buộc CLAUDE.md §5.2) |
| Staging sản phẩm theo org | Không đặt trên 2 VPS này. Org tự lo, hoặc Owner quyết riêng |
| Cô lập bằng VM | Kernel host dùng chung, gVisor giảm rủi ro nhưng **không bằng VM**. Chấp nhận có điều kiện: chỉ org nội bộ hoặc org đã đồng ý bằng văn bản (R-34) |

---

## 3. Backlog điều chỉnh (MO = Multi-Org)

Quy ước:
- Branch: `ai/MO-xx-<slug>`. Commit có `[MO-xx]`.
- Cột "Owner review" = Có khi PR chạm danh sách loại trừ của `SELF_MERGE_POLICY.md`.
- Ước lượng chỉ để lập kế hoạch; gate quyết định việc đi tiếp, không phải ngày.

### Giai đoạn MO-0 — Kiểm kê và harness (không đổi hành vi)

| Task | ADT v1.0 | Nội dung | Người làm | Owner review |
|---|---|---|---|---|
| MO-01 | ADT-001 | Báo cáo gap tại HEAD mới nhất, cập nhật mục 1 của tài liệu này, cập nhật `KNOWN_ISSUES.md` (KI-001) | Claude | Không (docs) |
| MO-02 | ADT-002 | Kiểm kê mọi truy vấn SQL, cron, worker callback, webhook, export, dashboard không lọc `org_id` hoặc không có composite FK. Xuất bảng có file:dòng | agy2 | Không (docs + script đọc) |
| MO-03 | ADT-003 | Harness 2 org giả `Alpha`/`Beta`, gồm cả slug và provider trùng nhau. Viết test **tái hiện F-01, E04, F-02 ở trạng thái FAIL** trước khi sửa | agy1 | Có (test chạm worker/budget) |

**Gate G0:**
- Có báo cáo kiểm kê; test tái hiện đỏ đúng chỗ.
- Owner duyệt ADR-009..012 (mục 5).

### Giai đoạn MO-1 — Cô lập tenant (P0)

| Task | ADT v1.0 | Nội dung | Test (UAT v1.0) | Owner review |
|---|---|---|---|---|
| MO-04 | ADT-009 | **Worker identity gắn org** (sửa F-01): bảng credential runner `(org_id, token_sha256, expires_at, revoked_at)` hoặc thêm `org_id` vào `worker_instances`; claim và mọi callback lọc theo org của token. Token chung cũ chỉ hoạt động sau cờ và chỉ cho org mặc định; sau đó gỡ | T04, T08 | Có |
| MO-05 | ADT-005, 006 | **Ngân sách theo org và account** (sửa E04): lock `provider_budget:<org>:<account>`; `SUM` lọc `org_id` (+ account); hạn mức đọc từ bảng budget theo scope, fallback biến env cũ cho org hiện tại. Tiền dùng số nguyên micro USD (đã có) | T06, T07, T09 | Có |
| MO-06 | ADT-007 | **Resolver `secret_ref` cho provider account** (sửa F-03), áp dụng ADR-007: allowlist `env:AIDEV_SECRET_PROVIDER_<ORG>_<ACCOUNT>` / `file:/run/secrets/provider-<org>-<account>`; kiểm org khớp; coding và Manager nhận key qua resolver, không qua `config.claudeManager.apiKey` | T05 | Có |
| MO-07 | ADT-004 | **GitHub installation theo org** (sửa F-02): bảng ánh xạ `(org_id, installation_id, repo allowlist)`; webhook định tuyến theo installation đã đăng ký, không theo tên owner trong payload | T03, T13 | Có |
| MO-08 | ADT-004 | Bổ sung composite FK/unique theo org cho các bảng MO-02 chỉ ra. Migration `NOT VALID` rồi `VALIDATE`, có rollback và kiểm tra trước khi deploy | T02, T03 | Có |
| MO-09 | — | Timezone theo org (cột `orgs.timezone`, mặc định `Asia/Ho_Chi_Minh`) cho budget, release calendar, usage, notification (F-04) | T09, T16 | Có |

**Gate G1:**
- T01–T09 pass bằng integration test trên CI với 2 org giả (D-2026-12-23-01, D-2026-12-23-02; nghĩa T01, T02, T08 theo D-2026-12-23-03). T14 chuyển sang gate trước khi bật MO-12. Owner review từng PR. Bằng chứng: `docs/reports/G1_EVIDENCE.md`.
- **Trước G1: không onboard org thứ hai có run `remote_coding` hay provider account thật.**

### Giai đoạn MO-2 — Runner theo org trên VPS runner

| Task | ADT v1.0 | Nội dung | Owner review |
|---|---|---|---|
| MO-10 | ADT-009 | `compose.runner.yaml` thành template theo org (project name, network, volume, file token); script `deploy/runner/add-org-runner.sh` do operator chạy tay; cap đồng thời toàn VPS và theo org (mục 2.2); dọn workspace sau run, có bằng chứng; mở rộng `preflight.sh` để kiểm tách org | Có (deploy) |
| MO-11 | ADT-011, 015 | E2E thật: bounded patch → draft PR cho org pilot trên **repo thử**; cancel, crash, callback muộn; đối soát chi phí | Có |

**Gate G2:**
- T10, T12, T13, T08 pass với bằng chứng thật: run ID, SHA, link PR nháp, log đã redact.
- Không có bằng chứng thật thì tính năng giữ `OFF`.

### Giai đoạn MO-3 — Manager và mở rộng (P1)

| Task | ADT v1.0 | Nội dung | Ghi chú |
|---|---|---|---|
| MO-12 | ADT-014 | Gateway mỏng cho manager ngoài (MCP và REST fallback), service identity gắn org | Chỉ tool đọc + `task.create/assign/dispatch` + `review.request`. **Không** có tool approve, merge, deploy, đổi role, vượt ngân sách |
| MO-13 | ADT-012 | Chế độ `sandbox_agent` (tạo file mới theo contract) | Sau G2; cần ADR |
| MO-14 | ADT-016 | Policy 1.0.4: override số lô/ngày theo project | Owner quyết; soạn trong `policies/proposals/` |
| MO-15 | ADT-018 | UI chuyển org (server kiểm membership), dashboard ngân sách theo org/account | Sau G1 |
| MO-16 | ADT-017 | Runtime Gemini/Codex/Claude Code: **chỉ chế độ assisted** cho tới khi có ADR runtime và điều khoản provider được xác minh (O-06, O-10) | Không tự động hoá subscription |

**Để sau (P2):** đánh giá RLS (ADT-021), onboarding/offboarding đầy đủ (ADT-022), fair scheduling (ADT-023), hosted SaaS (ADT-024).

### Bỏ hoặc hoãn so với v1.0

- Pool VM riêng mỗi org: vì giữ hạ tầng.
- ADT-013 (Claude Agent SDK runtime, định tuyến 2 account): hoãn sau G2, cần ADR riêng.
- Mốc 5 ngày: thay bằng gate G0–G2.

### Ước lượng thô

MO-0 mất khoảng 2–3 ngày làm việc. MO-1 khoảng 1–1,5 tuần, chủ yếu chờ lượt review của Owner. MO-2 khoảng 1 tuần. Đây là ước lượng lập kế hoạch, **không phải cam kết**.

---

## 4. Cấu trúc quản lý vận hành đa org

### 4.1 Hai luồng công việc tách rời

| | **Luồng A — Phát triển Control Center** | **Luồng B — Org dùng Control Center** |
|---|---|---|
| Repo | `aidevteam` | Repo riêng của từng org |
| Ai làm | Claude điều phối; agy1/agy2 code trên máy dev | Agent của org: runner theo org (tự động), hoặc người dùng (assisted) |
| Backlog | `docs/backlog/issues-import.json` | Task trong DB, gắn `org_id`/`project_id` |
| Review/merge | Theo `SELF_MERGE_POLICY.md`; Owner merge danh sách loại trừ | Theo policy của org; người review của org. Draft PR không phải approval |
| Release | Release train Control Center 09:00/14:00, OPS-15 | Do org tự release. Control Center **không** deploy sản phẩm org ở giai đoạn này |
| Secret | Chỉ secret của Control Center | Provider key của org qua `secret_ref` theo org (sau MO-06); không có secret deploy production của org |

**Quy tắc:** không trộn backlog, branch, secret hay máy chạy giữa hai luồng. agy1/agy2 **không** nhận task của org khác. Claude (phiên điều phối) **không** giữ credential của org.

### 4.2 Vai trò và ánh xạ RBAC hiện có

| Vai trò | Hiện tại do ai giữ | RBAC hiện có | Khoảng trống |
|---|---|---|---|
| Platform Operator | Owner | `platform admin` (P2-03) + quyền SSH VPS | Người thay khi Owner vắng: `null` → fail closed (D-2026-12-21-13) |
| Org Owner | Người Owner chỉ định cho mỗi org; org nội bộ thì Owner kiêm | `org_admin` | Chưa tách quyền "duyệt ngân sách/provider" khỏi `org_admin` |
| Org Admin | Người do Org Owner chỉ định | `org_admin` | — |
| Project Manager (người hoặc AI) | Người, hoặc AI manager **chỉ đề xuất** (quy tắc PACE 6) | `maintainer` | Service identity cho AI manager chưa có (MO-12) |
| Reviewer | Người của org | `maintainer` | Chưa có ràng buộc "không duyệt việc của chính mình" theo actor |
| Auditor/Viewer | Theo org | `viewer` | Chưa có role auditor riêng (xem audit nhưng không xem nội dung task) |
| Runner | Instance theo org trên VPS runner | Token Worker API | Hiện là token chung (F-01) → MO-04 |

Các khoảng trống phải được bổ sung vào `RBAC_MATRIX.md` dưới dạng `REQUIRES_OWNER_APPROVAL`.

### 4.3 RACI

R = làm, A = chịu trách nhiệm cuối, C = tham vấn, I = được thông báo.

| Hoạt động | Platform Operator (Owner) | Org Owner | Claude (điều phối luồng A) | Runner/agent org |
|---|---|---|---|---|
| Onboard org mới | A/R | R | C (checklist, kiểm harness) | — |
| Tạo provider account + nạp secret lên VPS | R (chạy lệnh trên VPS) | A (cấp key, không qua chat) | — | — |
| Đặt/sửa ngân sách org | C | A/R | I | — |
| Cấp/thu hồi runner instance cho org | A/R | I | C (script, preflight) | — |
| Dispatch task của org | — | A | — | R |
| Review/merge PR sản phẩm của org | — | A/R | — | — |
| Release Control Center | A (duyệt) / R (chạy OPS-15) | I | R (hồ sơ, manifest) | — |
| Sự cố cô lập tenant | A/R | I/C | R (gom bằng chứng, postmortem nháp) | — |
| Offboard org | A/R | R (xác nhận xuất/xoá dữ liệu) | C | — |

### 4.4 Nhịp vận hành

- **Hằng ngày:** báo cáo trạng thái như hiện nay, thêm mục theo org: số run, run bị chặn (ngân sách/policy), chi phí, % ngân sách đã dùng, hàng chờ runner.
- **Hằng tuần:**
  - đối soát chi phí theo org/account với báo cáo provider (dùng admin key theo ADR-008 nếu đã duyệt);
  - xem audit các lần truy cập chéo org bị từ chối;
  - xem dung lượng đĩa VPS runner.
- **Mỗi release Control Center:** manifest thêm mục "Ảnh hưởng tenant" và kết quả harness 2 org.
- **Ngưỡng ngân sách (đề xuất):** cảnh báo ở 70/85/95%. Tới 100% thì dừng dispatch **chỉ org đó**, không ảnh hưởng org khác. Không có bypass tự động.

### 4.5 Sự cố cô lập tenant

Mọi dấu hiệu rò rỉ dữ liệu, ngân sách hoặc credential giữa các org mặc định là **SEV1**. Xử lý theo thứ tự:

1. Thu hồi token runner của org liên quan; tắt cờ Worker API nếu chưa khoanh vùng được.
2. Gom bằng chứng bằng `collect-evidence.sh`, chỉ đọc.
3. Thông báo Org Owner của các org bị ảnh hưởng (hành động ra ngoài → Owner xác nhận).
4. Hotfix theo quy trình SEV1 hiện có (P6-04), Owner duyệt riêng.
5. Postmortem (`release:postmortem`).

### 4.6 Kiểm soát thay đổi

- Mọi PR chạm tenant scope, worker, budget, secret hoặc GitHub installation nằm trong danh sách loại trừ tự merge → Owner review. Danh sách hiện có đã bao phủ, không cần sửa policy.
- Sau G1, harness 2 org nên trở thành một phần của check `ci` bắt buộc. Việc này sửa `.github` → Owner duyệt.

### 4.7 Checklist onboarding org (gate trước khi bật run thật)

1. Org Owner được chỉ định; ghi vào `DECISION_LOG.md`.
2. Org tạo trên Control Center (`admin org create`); gán role.
3. GitHub App được cài lên repo của org; ánh xạ installation (sau MO-07).
4. Provider account được tạo. Secret do Platform Operator nạp lên VPS; không đi qua chat, issue hay repo.
5. Đặt ngân sách và timezone.
6. Cấp runner instance (sau MO-10); chạy `preflight.sh`.
7. Harness 2 org pass trên bản đang chạy.
8. Owner ghi quyết định GO cho org đó.

---

## 5. Quyết định Owner cần ký

| # | Quyết định | Đề xuất | Owner quyết (21/12/2026) |
|---|---|---|---|
| Q1 | Cho nhiều org dùng chung kernel VPS runner (gVisor, instance riêng) | Chấp nhận cho org nội bộ hoặc org đồng ý bằng văn bản; org khách ngoài cần runner riêng | Đồng ý (D-2026-12-21-17) |
| Q2 | Nới ràng buộc CLAUDE.md §5.2 ("Control Center chưa giữ production secrets của sản phẩm khác") | Cho phép giữ `secret_ref` **provider API key** của org; **không** giữ secret deploy production của org | Đồng ý (D-2026-12-21-18) |
| Q3 | Thứ tự P0 | F-01 (worker) → E04 (budget) → F-03 (secret) → F-02 (GitHub) → composite FK → timezone | Đồng ý (D-2026-12-21-19) |
| Q4 | Cap runner | Toàn VPS 2 run; mỗi org 1 khi ≥ 2 org hoạt động | **Tổng 3, mỗi org 2** (D-2026-12-21-20) |
| Q5 | ADR mới ở trạng thái PROPOSED: ADR-009 (tenancy + runner topology), ADR-010 (provider identity/budget, đối chiếu ADR-007/008), ADR-011 (GitHub installation theo org), ADR-012 (gateway manager MCP/REST) | Soạn ở MO-01 | Soạn cả 4 (D-2026-12-21-21) |
| Q6 | RLS | Hoãn; thay bằng composite FK + harness 2 org + gate G1. Đánh giá lại ở P2 | Hoãn tới P2 (D-2026-12-21-22) |
| Q7 | Runtime subscription (Claude Code Pro, Codex Pro, Gemini) | Chỉ chế độ assisted cho tới khi có ADR runtime và điều khoản được xác minh | Chỉ assisted (D-2026-12-21-23) |
| Q8 | Policy 1.0.4 override số lô/ngày theo project | Chỉ làm nếu org pilot thật sự cần | Chưa cần (D-2026-12-21-24) |
| Q9 | Cấu hình VPS production (CPU/RAM/đĩa) | Owner cung cấp để tính tải Control Plane | 4 vCPU, 8 GB — UNVERIFIED (D-2026-12-21-25) |

---

## 6. Rủi ro mới (đề xuất thêm vào `RISKS.md`)

| ID | Rủi ro | Mức | Giảm thiểu |
|---|---|---|---|
| R-34 | Nhiều org dùng chung kernel VPS runner | Cao | gVisor, instance/network/volume riêng, chỉ org nội bộ (Q1) |
| R-35 | Worker token chung cho phép nhận run chéo org (F-01) | Nghiêm trọng khi có org thứ 2 | Không onboard org thứ 2 có run thật trước G1; MO-04 |
| R-36 | VPS runner 4 vCPU nghẽn khi nhiều org; cap 3 run vượt CPU (D-2026-12-21-20) | Trung bình | Admission cap 3/2; đo thời gian build/test ở MO-10; theo dõi tuổi hàng chờ; Owner quyết lại cap hoặc thêm runner |
| R-37 | Phạm vi gateway/manager lan rộng làm chậm P0 | Cao | Gate cứng; MO-12+ chỉ sau G1/G2 |
| R-38 | Repo public lộ tên khách hàng, domain, ngân sách | Trung bình | Chỉ ghi định danh trung tính; chi tiết org nằm trong DB/tài liệu riêng |

---

## 7. Điều kiện dừng

- Chưa qua G1 → không onboard org thứ hai có run thật hay provider account thật.
- Chưa qua G2 → runner theo org giữ `OFF` cho run thật.
- Điều khoản provider chưa xác minh → runtime đó chỉ chạy assisted.
- Cần migration chạm dữ liệu production, ánh xạ dữ liệu cũ sang org không chắc chắn, hoặc vượt ngân sách → dừng và hỏi Owner.
- Không tắt guardrail hay gate để kịp tiến độ (CLAUDE.md quy tắc cứng 12).

## Owner cần kiểm tra

- Mục 1.2: xác nhận đánh giá F-01 là ưu tiên số 1.
- Mục 2.3 và Q1: chấp nhận mô hình runner instance theo org trên VPS runner hiện có.
- Mục 4: RACI và quy tắc tách luồng A/B.
- Mục 5: Q1–Q9 đã quyết; kiểm lại cách ghi ở `DECISION_LOG.md` (D-2026-12-21-17..26).
- Q4: cap 3/2 chạy vượt CPU; xem kết quả đo ở MO-10.
- Tài liệu do AI soạn từ đọc code tĩnh; cần người review.
