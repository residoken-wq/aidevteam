# Kế hoạch Chụp màn hình Hướng dẫn (`P9-03A`)

> Hợp đồng thuần trong [`packages/contracts/src/doc-capture-plan.ts`](../../packages/contracts/src/doc-capture-plan.ts) (`@aidevteam/contracts`).
> Tham chiếu giao diện: [`docs/ux/UX_FLOWS.md`](../ux/UX_FLOWS.md) và danh sách route thực tế trong `apps/web/app/`.
> Tuân thủ [`CLAUDE.md`](../../CLAUDE.md) §2 & §9 (không dùng dữ liệu thật, không lộ secret, mọi bước xuất bản tài liệu đều cần con người duyệt).

---

## 1. Mục đích và ranh giới phạm vi

`P9-03A` định nghĩa **hợp đồng dữ liệu và bộ kiểm tra an toàn thuần** (pure functions, không chạy Playwright/trình duyệt, không gọi mạng/DB/AI, không import `node:*`) cho kế hoạch chụp màn hình hướng dẫn sử dụng sản phẩm:

- Chuẩn hoá cấu trúc kế hoạch chụp (`DocCapturePlanSchema`) gắn với bộ dữ liệu giả cố định (`seed_demo_v1`).
- Chặn sớm các rủi ro lộ thông tin nhạy cảm trước khi runner Playwright (`P9-03B`, sau khi Owner duyệt) thực thi: cấm route xác thực/API/secret, bắt buộc che vùng (`masks`) trên route nhạy cảm, chỉ cho phép nhập giá trị giả tường minh (`fill_fake`), cấm selector nhắm vào trường `password`/`token`/`secret` hoặc `javascript:`.
- Tạo mã băm bất biến `capturePlanDigest(plan)` (`sha256:<hex>`) để đối chiếu với bản duyệt trước khi chạy và khi xuất bản ở `P9-05A`.
- Luôn trả `requiresHuman: true`: mọi kế hoạch và ảnh chụp đầu ra đều phải có người kiểm tra, **không** tự động xuất bản.

---

## 2. Schema kế hoạch (`DocCapturePlanSchema`)

Mọi object đều dùng `.strict()` (từ chối field lạ) và chặn ký tự null `\u0000`.

| Trường | Kiểu / Ràng buộc | Mô tả |
|---|---|---|
| `plan_id` | `SlugSchema` (`^[a-z0-9][a-z0-9-]{1,62}$`) | Định danh kế hoạch chụp |
| `release_version` | Semver (`MAJOR.MINOR.PATCH[-pre][+build]`, ≤ 128 ký tự) | Phiên bản mà kế hoạch được viết cho. **Không** phải release của ảnh: release của ảnh lấy từ `--release-version` / `--release-sha` lúc chụp (§6, `P9-07C`) |
| `dataset` | Literal `"seed_demo_v1"` | Chỉ cho phép dataset giả cố định |
| `viewport` | `{ width: int(320..3840), height: int(320..2160) }` | Kích thước khung hình trình duyệt |
| `steps` | Mảng `1..100` phần tử (`DocCaptureStepSchema`) | Danh sách bước tuần tự |

### Cấu trúc mỗi bước (`DocCaptureStepSchema`)

| Trường | Kiểu / Ràng buộc | Mô tả |
|---|---|---|
| `id` | `SlugSchema`, **duy nhất** trong `steps[]` | Mã bước |
| `route` | Bắt đầu `/`, chỉ `[A-Za-z0-9/_-]`, ≤ 256 ký tự, không `?`, `#`, `//` | Đường dẫn tương đối cần mở |
| `action` | `"visit" \| "click" \| "fill_fake" \| "wait_for"` | Hành động trên trang |
| `selector` | Tuỳ chọn, `1..200` ký tự (không trắng toàn bộ), cấm `javascript:` | CSS/Playwright selector |
| `value_fake` | Bắt buộc và **chỉ dùng** khi `action === "fill_fake"`; ≤ 200 ký tự; phải khớp `*@example.com` (không khoảng trắng, một `@`), hoặc bắt đầu `"Test "` (có ký tự không trắng theo sau), hoặc `"Học viên Test"` / `"Học viên Test ..."` | Giá trị giả nhập vào form |
| `capture` | `"screenshot" \| "none"` | Có chụp ảnh tại bước này hay không |
| `masks` | Mảng `0..50` selector (mỗi phần tử `1..200` ký tự, cấm `javascript:` và `\u0000`) | Danh sách selector cần Playwright che (`mask`) khi chụp |

### Digest kế hoạch (`capturePlanDigest(plan)`)

Hàm `capturePlanDigest(plan)` trả chuỗi `"sha256:<64 hex>"` tính từ JSON chuẩn hoá (`canonicalJson(plan)` + `sha256Hex(...)` tái sử dụng trực tiếp từ [`packages/contracts/src/github-issue.ts`](../../packages/contracts/src/github-issue.ts) — thuần JavaScript, không import `node:*`).

---

## 3. Bộ kiểm tra an toàn & Bảng mã vi phạm (`evaluateCapturePlanSafety`)

Chữ ký: `evaluateCapturePlanSafety(plan, options)` → `{ ok: boolean, violations: { step_id, code }[], requiresHuman: true }`.

- `options.allowedRoutes`: danh sách route được phép chụp (bắt buộc truyền vào; khớp theo từng segment, hỗ trợ segment động `:param` như `/projects/:slug/tasks`).
- `options.sensitiveRoutes`: tuỳ chọn; nếu bỏ qua, mặc định áp dụng `DEFAULT_SENSITIVE_CAPTURE_ROUTES` (`/audit`, `/approvals`, `/support/tickets`, `/support/:slug/tickets`, `/support/:slug/tickets/:ticketId`). Khớp theo prefix phân ranh giới segment (hỗ trợ `:param`).
- **Tính tất định (deterministic):** vi phạm được phát sinh theo thứ tự kế hoạch (`__plan__` trước, sau đó lần lượt `steps[0..N-1]`) và sắp xếp theo mã vi phạm (`code`) trong cùng một bước.
- `requiresHuman` luôn là `true` dù `ok` là `true` hay `false`.

| Mã vi phạm (`code`) | `step_id` | Điều kiện kích hoạt |
|---|---|---|
| `dataset_not_demo` | `"__plan__"` | `plan.dataset !== "seed_demo_v1"` |
| `route_not_allowed` | `<step.id>` | `step.route` không hợp lệ, nằm ngoài `options.allowedRoutes`, **hoặc** chứa từ khoá cấm mặc định (`auth`, `login`, `callback`, `settings/secrets`, `api`, không phân biệt hoa thường — kể cả khi có mặt trong `allowedRoutes`) |
| `mask_required` | `<step.id>` | `step.capture === "screenshot"` trên route thuộc `sensitiveRoutes` nhưng `step.masks` rỗng (`[]`) |
| `fill_value_not_fake` | `<step.id>` | `step.action === "fill_fake"` với `value_fake` thiếu hoặc không khớp mẫu giả rõ ràng; hoặc `value_fake` xuất hiện trên action khác |
| `selector_forbidden` | `<step.id>` | `step.selector` nhắm `input[type=password]` hoặc chứa `token`, `secret`, `password`, `javascript:` (không phân biệt hoa thường), hoặc `\u0000` |

---

## 4. Danh sách route đã duyệt (`D-2026-12-21-14`, PR #323)

> **Trạng thái:** Đã được Owner phê duyệt theo quyết định `D-2026-12-21-14` (PR #323): chụp toàn bộ các nhóm route ở §4.2 và §4.3 với dataset giả `seed_demo_v1`; nhóm §4.3 bắt buộc che bằng `[data-capture-mask]`; `/login`, `/api/*`, `/auth/*` tiếp tục bị cấm cứng. Kế hoạch chuẩn lưu tại [`docs/operations/capture-plans/seed_demo_v1.json`](./capture-plans/seed_demo_v1.json).

### 4.1 Route bị cấm mặc định (`FORBIDDEN_CAPTURE_ROUTE_KEYWORDS`)

Mọi route chứa `auth`, `login`, `callback`, `settings/secrets`, `api` (kể cả trong `allowedRoutes`) đều bị chặn cứng:

- `/login` (`apps/web/app/login/page.tsx`)
- Mọi endpoint `/api/*`, `/auth/*`, `/oauth/callback`, `/settings/secrets`

### 4.2 Route đề xuất cho phép (`allowedRoutes` đề xuất — chạy với `seed_demo_v1`)

| Nhóm | Route trong `apps/web/app` | Ghi chú |
|---|---|---|
| Trang chủ & Tổng quan | `/`, `/dashboard`, `/metrics`, `/portfolio`, `/usage` | Số liệu từ dữ liệu seed giả |
| Project & Task | `/projects`, `/projects/:slug/tasks`, `/projects/:slug/tasks/:number`, `/projects/:slug/tasks/:number/contract`, `/projects/:slug/tasks/:number/runs`, `/projects/:slug/planning`, `/projects/:slug/github`, `/tasks` | Dùng `example-project` từ seed |
| Agent & Worker & Run | `/agents`, `/agents/chart`, `/agents/monitor`, `/workers`, `/runs`, `/runs/:id` | Worker mock, không lộ env/secret |
| Release & Lịch | `/releases/calendar` | Chỉ hiển thị (O-07) |
| Hỗ trợ (KB & Registry) | `/support`, `/support/:slug`, `/support/:slug/kb` | Dữ liệu KB & product giả |

### 4.3 Route đề xuất xếp vào nhóm nhạy cảm (`sensitiveRoutes` — bắt buộc `masks` khi `capture === "screenshot"`)

| Route | Lý do cần che (`masks`) |
|---|---|
| `/audit` | Chứa actor, action, target và lịch sử truy vết |
| `/approvals` | Chứa digest release, approver GitHub ID, thông tin hotfix/train |
| `/inbox` | Chứa danh sách việc chờ Owner và escalation |
| `/members`, `/projects/:slug/members` | Chứa danh sách thành viên, GitHub login/user ID |
| `/platform/orgs` | Danh sách org cấp platform admin |
| `/provider-accounts` | Chứa tên `secret_ref` và cấu hình tài khoản provider |
| `/profile` | Chứa thông tin định danh tài khoản đang đăng nhập |
| `/support/:slug/tickets`, `/support/:slug/tickets/:ticketId` | Chứa mô tả ticket, `tenant_hash`, `end_user_ref`, evidence |

### 4.4 Route đề xuất không đưa vào kế hoạch chụp UI

- `/embed` (`apps/web/app/embed/page.tsx`): widget iframe yêu cầu origin handshake riêng.
- `/health` (`apps/web/app/health/route.ts`): endpoint JSON kiểm tra sức khoẻ hệ thống.

---

## 5. Câu hỏi cho Owner (`Owner cần kiểm tra`)

1. **Chốt danh sách `allowedRoutes` và `sensitiveRoutes` cho `P9-03B`:** Owner có đồng ý với danh sách route đề xuất ở mục 4 (cho phép nhóm hướng dẫn chính, bắt buộc mask nhóm `/audit`, `/approvals`, `/inbox`, `/members`, `/platform/orgs`, `/provider-accounts`, `/profile`, `/support/:slug/tickets*`, và loại `/embed`) hay cần thêm/bớt route nào?
2. **Thẩm quyền duyệt ảnh chụp / video trước khi xuất bản (liên hệ `P9-05A`):** Trong `P9-05A` (*Documentation review/approval & publishing*), ai có quyền duyệt artifact chụp màn hình trước khi xuất bản — chỉ Owner (`residoken-wq`) hay cho phép `org_admin` được chỉ định? Quy trình có yêu cầu gắn `capturePlanDigest` cùng SHA-256 của từng ảnh vào bản ghi duyệt bất biến không?
3. **Chuẩn selector mask trên UI (`P9-03B`) — Đã trả lời (`D-2026-12-20-15`, `P9-03C`):** Thống nhất gắn thuộc tính `data-capture-mask=""` trên các phần tử/component hiển thị dữ liệu nhạy cảm trong `apps/web` và dùng selector chung `CAPTURE_MASK_SELECTOR` (`[data-capture-mask]`) trong capture plan thay cho selector CSS riêng theo từng route.

---

## 6. Chạy runner (`P9-03B`)

Runner [`scripts/doc-capture/run-capture.mjs`](../../scripts/doc-capture/run-capture.mjs) thực thi kế hoạch chụp bằng Playwright trên stack local với dữ liệu giả `seed_demo_v1`:

1. **Chạy trọn gói (dựng DB test + seed giả + API + Web + tạo dữ liệu động + runner):**
   ```bash
   DOC_CAPTURE_OUT=artifacts/doc-capture/seed-demo-v1 \
   DOC_CAPTURE_RELEASE_VERSION=<X.Y.Z> DOC_CAPTURE_RELEASE_SHA=<40-hex> \
     bash tests/e2e/run-local.sh
   ```
   (Mặc định dùng `docs/operations/capture-plans/seed_demo_v1.json`; trước khi chạy runner, [`scripts/doc-capture/seed-demo-vars.mjs`](../../scripts/doc-capture/seed-demo-vars.mjs) tạo task, mock run, support product, ticket, provider account và gán project member giả qua API local rồi truyền vào runner bằng `--var` (route `/support/[slug]` nhận **slug dự án** `example-project`, P9-03E); `run-local.sh` tạo thêm release manifest giả bằng admin CLI từ [`demo-release-manifest.json`](../../scripts/doc-capture/demo-release-manifest.json); có thể ghi đè kế hoạch bằng `DOC_CAPTURE_PLAN=...`.)

2. **Chạy trực tiếp runner khi stack local đã bật:**
   ```bash
   pnpm doc:capture \
     --plan docs/operations/capture-plans/seed_demo_v1.json \
     --base-url http://localhost:3910 \
     --out artifacts/doc-capture/seed-demo-v1 \
     --release-version <X.Y.Z> \
     --release-sha <40-hex> \
     --session-cookie-from-env ADMIN_TOKEN \
     --var taskNumber=1 \
     --var runId=<run-uuid> \
     --var ticketId=<ticket-uuid>
   ```
   Giá trị `--var name=value` chỉ chấp nhận ký tự `[A-Za-z0-9-]`; mọi route sau khi thay `{{name}}` đều được kiểm tra lại qua `DocCapturePlanSchema` và `evaluateCapturePlanSafety`.

3. **Kiểm tra unit test thuần của runner:**
   ```bash
   pnpm test:scripts
   ```

**Gắn ảnh với release (`P9-07C`):**
- `--release-version` (đúng `X.Y.Z`) và `--release-sha` (đủ 40 ký tự hex thường) là bắt buộc; thiếu hoặc sai định dạng thì exit `2`, không mở trình duyệt. `run-local.sh` kiểm hai biến `DOC_CAPTURE_RELEASE_*` trước khi tạo DB và build.
- `manifest.json` ghi `release_version` và `release_sha` ở cấp gốc và trên từng ảnh. `release_version` trong plan chỉ được ghi riêng ở `plan_declared_release_version`; nếu khác giá trị truyền vào, runner in một dòng `Note`.
- App **không** công bố version hay SHA đang chạy (`/health/*` cố ý không trả version), nên runner không đối chiếu được. Manifest luôn ghi `release_source: "operator_supplied"` và `release_verified: false`. Người chụp phải tự checkout và build đúng SHA trước khi chạy.

**Lưu ý an toàn:**
- Runner từ chối `--base-url` khác `http://localhost` / `http://127.0.0.1` (exit `2`), từ chối `--var` chứa ký tự ngoài `[A-Za-z0-9-]` (exit `2`), dừng trước khi mở trình duyệt nếu `evaluateCapturePlanSafety` không đạt hoặc còn biến `{{...}}` chưa thay (exit `3`).
- Fail closed sau `page.goto(...)`: nếu response là `null` hoặc `status >= 400`, hoặc bị redirect về `/login*` (`session không hợp lệ`), bước sẽ fail (exit `4`, xoá ảnh nếu có); redirect cùng origin sang route khác không phải `/login` sẽ ghi cảnh báo trong `manifest.json` (`warnings`).
- Fail closed nếu route nhạy cảm có `mask_count === 0` (xoá PNG chưa che, exit `4`).
- Đầu ra gồm các file PNG và `manifest.json` (`plan_digest`, `release_version`, `release_sha`, `release_source`, `release_verified`, danh sách file + `sha256` + `route` + `mask_count`, `warnings` nếu có, `requiresHuman: true`). Thư mục `artifacts/doc-capture/` được loại trừ trong `.gitignore`, **không** commit ảnh chụp vào repo.
