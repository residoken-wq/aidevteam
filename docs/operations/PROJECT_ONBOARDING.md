# Hướng dẫn đưa một project thật vào Control Center (OPS-04)

> **Trạng thái:** `DRAFT`, Claude soạn ngày 11/12/2026 để Owner dùng sáng 12/12/2026. Chưa chạy thử trên production.
> **Project đưa vào:** website `tramdungcamxuc.com`, code nằm ở repo GitHub `tdcx` (cùng tài khoản Owner). Trong tài liệu này repo viết là `<github_owner>/<tdcx_repo>`; không ghi tên đầy đủ (R-28, `GITHUB_APP.md`).
> **Phạm vi:** chỉ dùng tính năng đã có trong code ở `main` (mốc `12bff7b`). Lệnh, biến môi trường và route đều lấy từ repo. Chỗ nào chưa kiểm chứng thì ghi `UNVERIFIED`, kèm nơi cần kiểm.
> **Quy tắc cứng:** không dán secret vào chat, issue, PR hay repo. `app.env` chỉ Owner sửa trên VPS. Bật cờ nào là quyết định riêng của Owner (`docs/releases/0.4/RELEASE_MANIFEST.md`). Claude và AI không duyệt thay người.

---

## 0. Tóm tắt nhanh: phần nào chạy được hôm nay

| Phần | Bản 0.4 đang chạy (`2c96348`) | Sau khi deploy 0.5 (train 14:00 ngày 12/12) | Còn bị chặn dù đã có 0.5 |
|---|---|---|---|
| Người dùng, org, role, project, thành viên project | ✅ | ✅ | — |
| Task, Kanban, epic/milestone/sprint, task contract | ✅ | ✅ | — |
| Agent, provider account, worker, dispatch | Chỉ có **mock worker**, run không chạy code thật | Như 0.4 | Chưa có worker thật hay AGY (CLAUDE.md §2-8, O-06) |
| Liên kết repo `tdcx`, đồng bộ PR/check, `/projects/tdcx/github` | ❌ | ❌ | **Production chưa chạy tiến trình `worker-main`** (mục 4.2) |
| Tạo GitHub issue từ task contract | ❌ (cờ tắt) | ❌ | Container `api` chưa được mount private key của GitHub App (mục 4.2) |
| `claude-review` trên PR | ❌ | ❌ | Cần `worker-main`, `ANTHROPIC_API_KEY` và Owner quyết định chi phí |
| CSKH: support product, environment, KB, release | ✅ (API + một phần UI) | ✅ | — |
| Widget CSKH nhúng vào `tramdungcamxuc.com` | Cờ `SUPPORT_GATEWAY_ENABLED` tắt | Bật được nếu Owner duyệt | Cần Owner quyết định mục 7.0 |
| Xem ticket | ✅ `org_admin` | ✅ `org_admin`, `maintainer` | `maintainer` xem được từ 0.5 (`support_ticket:read`, PR #201 đã merge, D-2026-12-11-02) |
| Panel gợi ý cho ticket (P8-07B) | ❌ | ✅ (PR #199) | Chỉ gợi ý, người quyết định |

**Kết luận thẳng:** ngày 12/12, Owner dùng được **quản lý task thủ công** (Kanban, contract, sprint) và **CSKH** (sau 0.5, khi đã bật gateway). Phần GitHub tự động (đồng bộ PR/check, tạo issue, `claude-review`) và agent chạy code thật **chưa chạy được trên production**. Nếu cần phần GitHub, phải có một release thay đổi `deploy/compose.yaml` (thêm service worker và mount key). File này thuộc `deploy/**` nên Owner phải review.

---

## 1. Điều kiện trước

### 1.1 Phiên bản production

- Production đang chạy **Release 0.4** (`2c96348`). Release 0.5 dự kiến lên ở **train 14:00 ngày 12/12/2026**.
- Các merge sau 0.4 có ảnh hưởng tới onboarding (theo `git log 2c96348..HEAD --merges --first-parent`):

| PR | Task | Ảnh hưởng tới onboarding | Cần 0.5? |
|---|---|---|---|
| #199 | P8-07B | `GET /support/products/:id/tickets/:ticketId/suggestions` và panel gợi ý ở `/support/[slug]/tickets/[ticketId]` | **Có** |
| #183 | P6-03B | Release train 2 khung giờ (`--window HH:MM`, migration `0042`) | Có. Không dùng cho `tdcx` (mục 1.3) |
| #187 | P6-01c | Kích hoạt policy v1.0.3 | Có. Không ảnh hưởng onboarding |
| #182 | OPS-07 | Sửa script vận hành | Không ảnh hưởng onboarding |
| #185, #186, #188–#198, #200 | P8-07A…P8-11A, P9-*, P10-* | Hàm thuần trong `packages/contracts`, tài liệu, test. **Chưa có API/UI**, trừ phần được #199 dùng lại | Không có tác dụng trực tiếp |

- Các bước ở **mục 2, 3, 5, 6** và phần tạo support product/KB ở **mục 7** chạy được ngay trên 0.4.

### 1.2 Truy cập

- URL production: `https://aicenter.conix.cloud` (`OPS_RUNBOOK.md`).
- Đăng nhập bằng GitHub OAuth (`AUTH_SETUP.md`). Chỉ người có trong allowlist đăng nhập được.
- Người chạy lệnh trên VPS: Owner hoặc người vận hành. Trong tài liệu này, viết tắt:

```bash
DC="sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml"
```

  Admin CLI trong image api: `node node_modules/@aidevteam/db/dist/admin-cli.js` và `node node_modules/@aidevteam/db/dist/allowlist-cli.js`. Đường dẫn này lấy theo `AUTH_SETUP.md` §3. Theo ghi chú ở đó, đường dẫn mới kiểm chứng trên bundle dựng cục bộ, **chưa chạy trên image thật** (`UNVERIFIED`).

### 1.3 Ràng buộc phạm vi

- CLAUDE.md §5.2: Control Center **không điều khiển release của sản phẩm khác**. Vì vậy:
  - không dùng `admin release train`, `hotfix` hay `gate` cho `tdcx`;
  - release của `tramdungcamxuc.com` vẫn làm theo quy trình riêng của `tdcx`.
- Khi đăng ký release ở mục 7.4, Control Center chỉ ghi **metadata** để KB biết phiên bản. Việc này không deploy gì.

---

## 2. Người dùng: allowlist, org, role

Không ghi tên hay email người thật. Lấy **GitHub user ID số** (không dùng username) từ trường `id` của `https://api.github.com/users/<login>` (`AUTH_SETUP.md` §3).

| # | Việc | Lệnh (chạy trên VPS) |
|---|---|---|
| 2.1 | Cho phép đăng nhập | `$DC run --rm api node node_modules/@aidevteam/db/dist/allowlist-cli.js add <github_user_id> "<ghi chú không chứa dữ liệu cá nhân>"` |
| 2.2 | Tạo org (bỏ qua nếu dùng org sẵn có) | `$DC run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js org create <org_slug> "<Tên tổ chức>"` |
| 2.3 | Gán role | `$DC run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js role grant <github_user_id> <org_slug> <role>` |
| 2.4 | Kiểm tra | `$DC run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js role list <org_slug>` |
| — | Gỡ (thu hồi luôn session) | `… allowlist-cli.js remove <github_user_id>` / `… admin-cli.js role revoke <github_user_id> <org_slug> <role>` |

Ở CLAUDE.md §11, cùng các lệnh này viết dạng `pnpm --filter @aidevteam/db allowlist …` / `… admin …` (chạy từ source). Mọi thay đổi đều ghi audit.

**Chọn role** (`packages/contracts/src/rbac.ts`; trạng thái `REQUIRES_OWNER_APPROVAL` theo `RBAC_MATRIX.md`):

| Role | Dùng cho | Quyền chính |
|---|---|---|
| `org_admin` | Owner | Mọi quyền, gồm `project:assign`, `member:write`, `provider_account:license`, `audit:read`, `support_product:write` (tạo product CSKH, duyệt KB, **xem ticket**) |
| `maintainer` | Dev chính của `tdcx` | `project:write`, `task:write`, `agent:write`, `worker:write`, `dispatch:execute`. xem ticket từ 0.5 (`support_ticket:read`, D-2026-12-11-02) |
| `viewer` | Người chỉ cần xem | Đọc dashboard, project, task, run, support product |
| `project_member` | Người chỉ làm trong project được gán | `task:write`, `dispatch:execute` trong project được gán (mục 3.2) |

Sau khi đã có `org_admin`, có thể gán hoặc gỡ role trên UI `/members` (`POST/DELETE /org/members/roles`). Người được gán vẫn phải có trong allowlist trước.

---

## 3. Tạo project `tdcx` trên UI (P2-10)

### 3.1 Tạo project

1. Đăng nhập bằng `org_admin` hoặc `maintainer`, chọn đúng org.
2. Vào `/projects` và điền form tạo project: `slug` = `tdcx`, `name` = `Trạm Dừng Cảm Xúc`, phần mô tả không bắt buộc.
3. Project **không** có trường repo hay environment. Schema `ProjectCreateSchema` chỉ có `slug`, `name`, `description`, và `org` lấy từ session.
   - Repo được liên kết riêng bằng CLI (mục 4.3).
   - Environment chỉ tồn tại ở phần CSKH (`staging`/`production`, mục 7).

### 3.2 Thành viên project

- Vào `/projects/tdcx/members` (cần `project:assign`, tức `org_admin`). Gán người dùng có role `project_member` với quyền `read` hoặc `write`.
- API sẽ từ chối người chưa có role `project_member` (`user_not_project_member`).

### 3.3 Kế hoạch (tuỳ chọn)

- `/projects/tdcx/planning`: tạo epic, milestone, sprint.

---

## 4. Tích hợp GitHub với repo `tdcx`

### 4.1 Hiện trạng đã ghi nhận

- GitHub App `conixaicenter` đã được đăng ký và cài trên **5 repo đã chọn** (`GITHUB_APP.md`).
  - **Có repo `tdcx` trong 5 repo đó hay không:** `UNVERIFIED`. Owner kiểm ở *Installed GitHub Apps → Configure*.
- Quyền giai đoạn 2 đã được duyệt: Issues, Pull requests, Checks là Read & write; Contents là Read-only.
- Webhook `ping` và header target (mục 4 của `GITHUB_APP.md`): `CHƯA CHẠY`.
- Ở 0.4 mọi cờ GitHub/Claude đều **tắt**. `deploy/release.sh` (bước 3) bắt operator gõ `yes` nếu có cờ nào bật.

### 4.2 Blocker kỹ thuật (đã kiểm trong code, chưa có trong 0.5)

1. **Không có tiến trình worker trên production.**
   - `deploy/compose.yaml` chỉ có `api`, `web`, `notifier`.
   - Đồng bộ webhook (`GITHUB_SYNC_ENABLED`), reconcile (`GITHUB_RECONCILE_ENABLED`) và `claude-review` (`CLAUDE_PR_REVIEW_ENABLED`) **chỉ** chạy trong `apps/api/dist/worker-main.js`.
   - Bảng `github_repositories` chỉ được ghi bởi sync/reconcile. Vì vậy `repo link` sẽ báo `repository not found in github_repositories` cho tới khi worker chạy.
2. **Container không đọc được private key của GitHub App.**
   - `GITHUB_APP_PRIVATE_KEY_FILE` phải là **đường dẫn file**: config từ chối PEM inline và từ chối `GITHUB_APP_PRIVATE_KEY`/`GITHUB_APP_PRIVATE_KEY_PEM`.
   - `deploy/compose.yaml` chưa mount file key nào vào `api` (chỉ `notifier` có mount SMTP password).
   - Hệ quả: bật `GITHUB_ISSUES_ENABLED` hay `GITHUB_CHECKS_PUBLISH_ENABLED` thì api fail ở bước đọc key.

Cách gỡ: cần một PR thay đổi `deploy/compose.yaml` để (a) thêm service chạy `node dist/worker-main.js` từ image api và (b) mount file key read-only. PR này **cần Owner review** (thuộc `deploy/**`, thuộc danh sách loại trừ tự merge) và đi theo release train. **Chưa có task hay PR cho việc này** (Owner quyết định, mục 9).

### 4.3 Các bước khi đã gỡ blocker (để sẵn)

| # | Ai | Việc |
|---|---|---|
| 1 | Owner (ngoài repo) | Bảo đảm App đã cài trên `<github_owner>/<tdcx_repo>`. Webhook URL `https://aicenter.conix.cloud/api/webhooks/github` (`GITHUB_APP.md` §3, `UNVERIFIED` khi deploy) |
| 2 | Owner (VPS) | Đặt key trong `/etc/aidevteam/app.env` (bảng 4.4), restart stack |
| 3 | Owner | Trên GitHub *Advanced → Recent Deliveries*: `ping` → 202 |
| 4 | Operator | Chờ sync hoặc reconcile, rồi chạy `$DC run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js repo list <org_slug>` |
| 5 | Operator | `… admin-cli.js repo link <org_slug> tdcx <github_owner>/<tdcx_repo>`. Mỗi repo chỉ gắn được 1 project trong 1 org. PR cũ được tự gắn vào task theo branch/title |
| 6 | Owner | Mở `/projects/tdcx/github`: thấy repo, PR, check |

Lệnh `repo link|unlink|list` có trong `packages/db/src/admin-cli.ts` nhưng **chưa có** trong bảng CLAUDE.md §11.

### 4.4 Biến môi trường cho phần GitHub (chỉ tên biến, không ghi giá trị)

| Biến | Đọc bởi | Bắt buộc khi | Ghi chú |
|---|---|---|---|
| `GITHUB_WEBHOOK_ENABLED` | api | Nhận webhook | |
| `GITHUB_WEBHOOK_SECRET` | api | `GITHUB_WEBHOOK_ENABLED=true` | Secret, ≥ 32 ký tự |
| `GITHUB_APP_ID` | api, worker | Bật bất kỳ cờ GitHub nào ở dưới | Số. Chỉ đặt khi đã xác minh header target của `ping` (`GITHUB_APP.md` §4 #4) |
| `GITHUB_APP_INSTALLATION_ID` | api, worker | như trên | Số |
| `GITHUB_APP_PRIVATE_KEY_FILE` | api, worker | như trên | Đường dẫn file **trong container**. Cần mount (blocker 2) |
| `GITHUB_SYNC_ENABLED` | worker | Đồng bộ webhook vào DB | |
| `GITHUB_RECONCILE_ENABLED`, `GITHUB_RECONCILE_INTERVAL_SECONDS` | worker | Đối soát định kỳ | 60..86400, mặc định 900 |
| `GITHUB_ISSUES_ENABLED` | api | Tạo issue từ contract (P5-04) | |
| `CLAUDE_MANAGER_ENABLED`, `ANTHROPIC_API_KEY`, `CLAUDE_MANAGER_MONTHLY_BUDGET_USD` | api, worker | `claude-review` | Secret. Budget phải > 0 và ≤ 10000. Owner quyết định chi phí |
| `CLAUDE_PR_REVIEW_ENABLED` | worker | `claude-review` | Cần `CLAUDE_MANAGER_ENABLED=true` |
| `GITHUB_CHECKS_PUBLISH_ENABLED`, `GITHUB_TRUSTED_REVIEW_APP_ID` | api | Đăng check `claude-review` (P5-07) | |

---

## 5. Agent, provider account, worker, dispatch: hôm nay "chạy" nghĩa là gì

Phần này phải hiểu rõ trước khi đánh giá sản phẩm:

- **Worker chỉ có loại `mock`** (`WORKER_TYPES = ["mock"]`). Dispatch từ chối mọi worker khác (`worker_not_dispatchable`).
- **Run không chạy code thật.** Cả mock worker trong api (`MOCK_WORKER_ENABLED`) lẫn `worker-main` đều dùng `MockRunner`.
- **Không có tích hợp thật nào được nối vào luồng dispatch:**
  - AGY/Antigravity: chưa tích hợp (CLAUDE.md §2-8, O-06). `packages/contracts/src/agy.ts` chỉ là schema mock.
  - Claude Coding Adapter (`apps/api/src/providers/claude-coding-adapter.ts`, P4-10): có code nhưng **không được gọi** ở đâu ngoài `providers/index.ts`.
- **Ở 0.4, `MOCK_WORKER_ENABLED` đang tắt.** Run dispatch sẽ nằm ở `QUEUED` tới khi bị huỷ.
  - Không nên bật mock trên production chỉ để có số liệu. Số liệu đó là giả và sẽ làm sai `/metrics` và `/usage`.

Nếu vẫn muốn ghi danh mục agent của `tdcx` để có org chart:

| # | Trang | Việc | Quyền |
|---|---|---|---|
| 1 | `/provider-accounts` | Tạo tài khoản provider (`anthropic`/`openai`/`google`/`github`/`other`). Chỉ lưu `secret_ref`, không lưu plaintext | `provider_account:write` |
| 2 | `/provider-accounts` | Đổi license (`approved`/`unverified`/`prohibited`). Agent gắn với account chưa `approved` thì không dispatch được | `org_admin` |
| 3 | `/agents`, `/agents/chart` | Tạo agent, xem org chart | `agent:write` |
| 4 | `/workers` | Tạo worker `mock`, `workspacePath` dạng `/srv/workers/tdcx` (đường dẫn tuyệt đối, ≥ 2 cấp, không nằm trong thư mục hệ thống). Có thể gắn `projectSlug = tdcx` | `worker:write` |
| 5 | `/agents/monitor`, `/runs` | Theo dõi worker, run, huỷ run | `agent:read` / `dispatch:execute` |

---

## 6. Task, Kanban, task contract → GitHub issue/PR

| Bước | Trang / API | Chạy được trên production? |
|---|---|---|
| Tạo task, kéo thả trạng thái | `/projects/tdcx/tasks` (Kanban), `/tasks` (tìm kiếm chung) | ✅ |
| Chi tiết, bình luận, dependency | `/projects/tdcx/tasks/[number]` | ✅ |
| Soạn và duyệt task contract | `/projects/tdcx/tasks/[number]/contract` (`PUT …/contract`, `POST …/contract/approve`) | ✅ |
| Xem prompt sinh từ contract | `GET …/contract/prompt` | ✅ (chỉ sinh văn bản, không gọi AI) |
| Tạo GitHub issue từ contract đã duyệt | Nút trên trang contract → `POST …/github-issue` | ❌ Trả 404 khi `GITHUB_ISSUES_ENABLED` tắt; repo phải đã link (mục 4) |
| Gắn PR vào task | Tự động khi PR sync về: branch `ai/t<n>-<slug>` hoặc title `[tdcx#<n>] …` (`packages/contracts/src/task-branch.ts`) | ❌ Cần `worker-main` |
| Review `claude-review` | `…/reviews` | ❌ Như mục 4.4 |
| Dispatch tới worker | Kanban / chi tiết task (task phải ở `TODO`/`IN_PROGRESS`, không bị chặn bởi dependency) | Chỉ có mock (mục 5) |

**Quy ước cho repo `tdcx` (nên áp dụng ngay):** dev tạo branch `ai/t<số task>-<slug>` và đặt tiêu đề PR bắt đầu bằng `[tdcx#<số task>]`. Làm vậy thì khi sync được bật, PR cũ sẽ tự gắn vào task (`repo link` có bước relink).

---

## 7. CSKH cho `tramdungcamxuc.com`

### 7.0 Owner cần quyết định trước khi làm mục 7.3 trở đi

1. **Secret của sản phẩm khác.**
   - CLAUDE.md §5.2 ghi: *"Control Center chưa giữ production secrets của HULA, TDCX hay sản phẩm khác"* (ràng buộc cho Release 0.1).
   - Widget cần một HMAC secret cho mỗi environment để xác minh Identity Token. Control Center chỉ lưu **`secret_ref`**, còn giá trị nằm trong `app.env` trên VPS. Dù vậy, VPS Control Center vẫn sẽ **giữ một secret của TDCX**.
   - Owner cần ghi quyết định vào `DECISION_LOG.md` là có chấp nhận việc này bây giờ hay không.
   - Nếu không chấp nhận: widget chỉ chạy được ở chế độ **ẩn danh**. Theo code, chế độ này vẫn bắt buộc `identity_verification_secret_ref` khi tạo environment, nhưng không dùng tới secret nếu không gửi token. Ở chế độ ẩn danh không tạo được ticket (`403 anonymous_ticket_not_allowed`).
2. **Dữ liệu cá nhân thật** (PACE AI Policy mục 3).
   - Site thật nghĩa là ticket và tin nhắn chứa dữ liệu của người dùng thật. Code hiện có:
     - redact PII trước khi lưu (`redact`/`redactDeep`);
     - không lưu email/tên trong claim (`sub` là ID giả danh, `tenant` là hash);
     - ghi audit `support_ticket.read` mỗi lần xem ticket;
     - chỉ `org_admin` xem được ticket.
   - Còn thiếu và đang `CHƯA CẤU HÌNH`: thời hạn lưu giữ hội thoại và ticket (chưa có job xoá), quyết định Q2/Q3 trong `SUPPORT_SDK_SPEC.md` §8.
   - Khi báo cáo hoặc chụp màn hình: chỉ dùng ID, không chép nội dung ticket.
3. **Bật `SUPPORT_GATEWAY_ENABLED`** trên production. Owner đã quyết định tắt ngày 08/12. Bật lại là quyết định mới.

### 7.1 Tạo support product

- Chưa có UI để tạo. `/support` và `/support/[slug]` chỉ hiển thị.
- Gọi API qua proxy `/api/*` của web, bằng một session `org_admin`. Cách đơn giản là mở DevTools console **trên chính trang `https://aicenter.conix.cloud`** (API bắt `Origin` phải trùng `PUBLIC_BASE_URL`). Cách gọi từ console chưa thử trên production (`UNVERIFIED`).

```js
await fetch("/api/projects/tdcx/support-product", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ product_slug: "tdcx", display_name: "Trạm Dừng Cảm Xúc" }),
}).then((r) => r.json());
```

### 7.2 Secret xác minh danh tính (chỉ Owner, trên VPS)

- Định dạng `secret_ref` được chấp nhận (`SUPPORT_GATEWAY.md` §2): `env:AIDEV_SECRET_SUPPORT_<NAME>` hoặc `file:/run/secrets/support-<name>`.
  - Dạng `file:` cần thêm mount trong compose, hiện chưa có. Vì vậy dùng dạng `env:`.
- Owner sinh secret ngẫu nhiên rồi thêm vào `/etc/aidevteam/app.env`, ví dụ tên biến `AIDEV_SECRET_SUPPORT_TDCX_PRODUCTION` (chỉ là ví dụ tên).
  - Cùng giá trị đó phải đặt vào secret store của **backend** `tdcx` để ký token.
  - Sau đó restart stack.
  - Thiếu hoặc rỗng → handshake trả `401` (fail closed).

### 7.3 Tạo environment

```js
await fetch("/api/projects/tdcx/support-product/environments", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    environment: "production",
    allowed_origins: ["https://tramdungcamxuc.com"],
    identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_TDCX_PRODUCTION",
  }),
}).then((r) => r.json());
```

- Server tự sinh `publishable_key_id` dạng `pk_prd_*`. Ghi lại giá trị này để nhúng widget; đây không phải secret.
- `allowed_origins` phải khớp chính xác origin của trang (`https://host[:port]`, không có path, không có wildcard, tối đa 20 origin).
  - Site chạy ở `https://www.tramdungcamxuc.com` hay không có `www`: `UNVERIFIED`. Thêm cả hai nếu cả hai đều dùng.
- Environment `staging` của `tdcx`: origin `CHƯA CẤU HÌNH`. Bỏ qua cho tới khi có.
- Sửa sau này: `PATCH /api/projects/tdcx/support-product/environments/production`.

### 7.4 Đăng ký release của website (metadata cho KB)

```js
await fetch("/api/projects/tdcx/support-product/environments/production/releases", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ release_version: "<semver>", target_sha: "<40 hex>", deployed_at: "<ISO-8601>" }),
}).then((r) => r.json());
```

`release_manifest_digest` không bắt buộc.

### 7.5 Knowledge Base

- Dùng UI `/support/tdcx/kb`: tạo bản nháp, sau đó `org_admin` duyệt.
- Nội dung chứa token, email, SĐT hoặc CCCD sẽ bị từ chối (`422 kb_content_contains_sensitive_data`).
- Bản đã duyệt không sửa được; muốn sửa thì tạo revision mới.
- Hạn chế khi tra cứu tiếng Việt: có dấu và không dấu là hai từ khác nhau (`SUPPORT_GATEWAY.md` §7.2).
- KB hiện **chỉ tra cứu nội bộ**, chưa trả lời người dùng qua widget. Widget đang trả một câu `system` cố định, chưa có AI.

### 7.6 Nhúng widget vào `tramdungcamxuc.com` (việc của team `tdcx`, sau khi gateway bật)

- SDK: `packages/support-sdk` (`mountSupportWidget`, README).
  - Gói này `"private": true`, **chưa publish lên npm**. Team `tdcx` phải copy bản build `dist/` hoặc nhúng trực tiếp iframe `https://aicenter.conix.cloud/embed?publishable_key_id=<pk_prd_…>`. Cách phân phối SDK: `UNVERIFIED`, Owner chọn.
- `baseUrl` = `https://aicenter.conix.cloud`; `publishableKeyId` lấy từ mục 7.3.
- Identity Token phải do **backend** `tdcx` ký:
  - HMAC-SHA256, định dạng `base64url(payload).base64url(hmac)`;
  - claim gồm `v`, `product` = `tdcx`, `env`, `sub` (ID giả danh, **không** dùng email), `tenant`, `iat`, `exp` (≤ 900 s), `nonce` (`SUPPORT_SDK_SPEC.md`).
  - Không ký token trong JavaScript phía trình duyệt.
- Không gửi token → người dùng ẩn danh: chat được, **không** tạo ticket được.

### 7.7 Ticket và gợi ý

| Việc | Trang | Quyền |
|---|---|---|
| Danh sách và chi tiết ticket | `/support/tdcx/tickets`, `/support/tdcx/tickets/[ticketId]` | `support_ticket:read`: `org_admin`, `maintainer` (từ 0.5; trên 0.4 chỉ `org_admin` qua `support_product:write`) |
| Panel gợi ý: phân loại, trùng lặp, SEV, bản nháp task, bản nháp phản hồi | Trang chi tiết ticket | **Cần 0.5**. Chỉ gợi ý (`requiresHuman: true`); **không** tự tạo task hay gửi phản hồi (PACE mục 6) |
| Chuyển ticket thành task | Làm tay: tạo task ở `/projects/tdcx/tasks` | Chưa có nút tự động (P8-08B chưa làm) |

### 7.8 Biến môi trường cho CSKH

`SUPPORT_GATEWAY_ENABLED`, `AIDEV_SECRET_SUPPORT_<NAME>` (secret), cùng các biến tuỳ chọn `SUPPORT_RATE_LIMIT_WINDOW_SECONDS`, `SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP`, `SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY`, `SUPPORT_RATE_LIMIT_MESSAGE_PER_IP`, `SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV`. Bỏ trống thì dùng mặc định 60/30/300/60/20.

---

## 8. Kiểm tra sau onboarding

### 8.1 Trước 0.5 (trên 0.4)

- [ ] Từng người dùng đăng nhập được; người ngoài allowlist bị từ chối.
- [ ] `role list <org_slug>` đúng như kế hoạch.
- [ ] `/projects` có `tdcx`; `/projects/tdcx/members` đúng danh sách gán.
- [ ] Tạo 1 task thử, kéo qua các cột Kanban, soạn và duyệt contract. Xem `/audit` có sự kiện tương ứng (`org_admin`).
- [ ] `/support/tdcx` hiện product (sau mục 7.1) và có banner gateway đang tắt.

### 8.2 Sau 0.5, khi đã bật gateway

- [ ] `https://aicenter.conix.cloud/embed?publishable_key_id=<pk_prd_…>` mở trực tiếp: trang chỉ được nhúng từ origin cho phép (CSP `frame-ancestors`).
- [ ] Trên `tramdungcamxuc.com`: widget hiện ra, gửi được tin nhắn, người dùng đã xác minh tạo được ticket.
- [ ] Ticket xuất hiện ở `/support/tdcx/tickets`; panel gợi ý hiện ra; `/audit` có `support_ticket.read`.
- [ ] Tắt thử token, hoặc dùng origin lạ: handshake bị từ chối hoặc `/embed` trả 404.
- [ ] Chạy `smoke.sh` theo `OPS_RUNBOOK.md` §2.1 và kiểm `/health/ready` = 200.

---

## 9. Đo hiệu quả

Các route đã có trong `apps/web/app`:

| Trang | Xem gì | Ghi chú |
|---|---|---|
| `/dashboard` | Tổng quan org | |
| `/portfolio` | Tình trạng các project, drilldown `tdcx` | `PORTFOLIO.md` |
| `/projects/tdcx/tasks`, `/tasks` | Lượng task theo trạng thái, tốc độ chuyển cột | Thước đo thực nhất trong 12/12 |
| `/inbox` | Việc chờ Owner | |
| `/support/tdcx/tickets` | Số ticket, thời gian xử lý | Đếm tay; chưa có dashboard CSKH riêng |
| `/metrics`, `/runs`, `/agents/monitor` | Số liệu run và worker | **Không có ý nghĩa** khi chỉ có mock (mục 5) |
| `/usage` | Chi phí ước tính | Chỉ có số khi bật Claude Manager |
| `/audit` | Ai làm gì | `org_admin` |

Đề xuất cách đo trong 1–2 tuần: so số task `tdcx` được đóng, số ticket được xử lý, và thời gian Owner bỏ ra mỗi ngày, với cách làm hiện tại. Phần agent và tự động hoá chưa đo được cho tới khi gỡ blocker ở mục 4.2 và mục 5.

---

## 10. Blocker và quyết định đang mở

| # | Hạng mục | Trạng thái |
|---|---|---|
| B-1 | Service `worker-main` trên production (sync, reconcile, `claude-review`) | Chưa có trong `deploy/compose.yaml`. Cần PR `deploy/**` có Owner review |
| B-2 | Mount private key GitHub App vào container (`GITHUB_APP_PRIVATE_KEY_FILE`) | Chưa có |
| B-3 | Repo `tdcx` có nằm trong installation của App không | `UNVERIFIED` |
| B-4 | Webhook `ping`, header target, `GITHUB_APP_ID` | `CHƯA CHẠY` |
| D-1 | Lưu `secret_ref` và secret HMAC của TDCX trên VPS Control Center (trái với ràng buộc §5.2 của Release 0.1) | Owner quyết định |
| D-2 | Bật `SUPPORT_GATEWAY_ENABLED` trên production | Owner quyết định (đã tắt ngày 08/12) |
| D-3 | Thời hạn lưu giữ hội thoại và ticket chứa dữ liệu người dùng thật | 90 ngày (D-2026-12-12-04); job xoá `SUPPORT_RETENTION_ENABLED`, xem `SUPPORT_GATEWAY.md` §5.1 |
| D-4 | `maintainer` xem ticket (PR #201) | Đã quyết (D-2026-12-11-02), đã merge, có hiệu lực từ 0.5 |
| D-5 | Bật Claude Manager: `CLAUDE_MANAGER_MONTHLY_BUDGET_USD`, `ANTHROPIC_API_KEY` | `CHƯA CẤU HÌNH`. Quyết định chi phí |
| D-6 | Origin staging của `tramdungcamxuc.com`; có dùng `www` hay không | `CHƯA CẤU HÌNH` / `UNVERIFIED` |
| D-7 | Cách phân phối `@aidevteam/support-sdk` cho team `tdcx` | `UNVERIFIED` |
| D-8 | Đường dẫn admin CLI trong image thật; gọi API tạo support product từ console | `UNVERIFIED` |

---

## Owner cần kiểm tra

1. Phạm vi ở mục 0: chấp nhận rằng ngày 12/12 chỉ đánh giá được **task thủ công + CSKH**; phần GitHub tự động và agent thật thì chưa.
2. Quyết định D-1, D-2, D-3 **trước** khi làm mục 7.2 trở đi, và ghi vào `DECISION_LOG.md`.
3. Có mở task để gỡ B-1 và B-2 (PR `deploy/compose.yaml`) không.
4. Kiểm B-3 trên GitHub (*Installed GitHub Apps → Configure*).
5. Khi thêm secret vào `app.env`: không dán giá trị vào chat, issue hay PR; sau khi sửa, chạy lại kiểm tra `A5` của runbook release để biết cờ nào đang bật.
6. Release 0.5 lên rồi mới làm mục 7.7 (panel gợi ý) và mục 8.2.
