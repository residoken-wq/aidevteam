# Báo cáo Kiểm thử Lạm dụng & Bảo mật Hồi quy (P10-01A)

- **Branch:** `ai/P10-01A-abuse-tests`
- **Phạm vi:** Kiểm thử lạm dụng/bảo mật hồi quy tự động chạy cục bộ trên bề mặt API (`apps/api`) và Web (`apps/web`) hiện có (Master Plan P10-01 Phần A). Không sửa mã chạy (`src/**`, `packages/**`, `deploy/**`), không gọi mạng ngoài `127.0.0.1`, không dùng công cụ tấn công bên ngoài.
- **File test mới:**
  - [abuse-helpers.ts](../../apps/api/test/abuse-helpers.ts)
  - [abuse-auth-csrf-oauth.test.ts](../../apps/api/test/integration/abuse-auth-csrf-oauth.test.ts)
  - [abuse-input-payload.test.ts](../../apps/api/test/integration/abuse-input-payload.test.ts)
  - [abuse-ratelimit-headers-webhook.test.ts](../../apps/api/test/integration/abuse-ratelimit-headers-webhook.test.ts)
  - [abuse-security-headers.test.ts](../../apps/web/lib/abuse-security-headers.test.ts)

---

## 1. Bảng tổng hợp 8 nhóm ca kiểm thử

| # | Nhóm kiểm thử | Ca mới thêm | Kết quả thật | Ca đã có sẵn (không lặp lại) |
|---|---|---:|---|---|
| 1 | **Phiên & CSRF** | 4 test | **4/4 PASS** (chặn `POST`/`PATCH`/`PUT`/`DELETE` sai/thiếu `Origin` kể cả `Referer` giả, `Origin: null`, port/scheme/trailing-slash/prefix bypass + ghi audit `csrf_origin_mismatch`; kiểm thuộc tính `__Host-`, `Path=/`, không `Domain`; thu hồi phiên khi user bị disable/logout; 11 biến thể cookie giả/độ dài bất thường/trùng tên -> `401`) | [auth.test.ts](../../apps/api/test/integration/auth.test.ts) (`POST /auth/logout` Origin, `GET /auth/logout` 404, cookie hết hạn/re-login, `HttpOnly`/`Secure`/`SameSite=Lax`), [agents.test.ts](../../apps/api/test/integration/agents.test.ts), [workers.test.ts](../../apps/api/test/integration/workers.test.ts), [tasks.test.ts](../../apps/api/test/integration/tasks.test.ts), [authz-matrix.test.ts](../../apps/api/test/integration/authz-matrix.test.ts), [isolation-regression.test.ts](../../apps/api/test/integration/isolation-regression.test.ts) |
| 2 | **OAuth** | 2 test | **2/2 PASS** (thiếu/sai/trùng `state` và `code` param, `error=access_denied`, `POST` lên route OAuth -> từ chối, 0 cuộc gọi GitHub; thử `redirect`/`return_to`/`next`/`redirect_uri`/`Host`/`X-Forwarded-Host` ngoài -> `Location` và `redirect_uri` giữ nguyên domain hợp lệ, không open redirect) | [auth.test.ts](../../apps/api/test/integration/auth.test.ts) (PKCE `S256`, không xin `scope`, băm `state`, mismatch, login CSRF attacker/victim, thiếu cookie `state`, dùng lại/hết hạn `state`, user ngoài allowlist) |
| 3 | **Input độc hại** | 7 test | **7/7 PASS** (đã sửa F-01..F-03 ở `FIX-01`, và mở rộng chặn `\u0000` sang toàn bộ schema chuỗi tự do còn lại ở `FIX-02`; trước đó ở P10-01A là 3 PASS + 3 `it.fails`). 15 route x 10 payload SQLi/path traversal/Unicode lạ/chuỗi 4.000 ký tự -> `< 500`, không rò rỉ thông tin; 8 path chứa `%00` đã validate -> `4xx`; 3 ca null byte `\u0000`/`%00` (F-01..F-03) đã được chặn bằng `SlugSchema` trong `verifyProjectScope` (`404`) và `rejectNullBytes` (`422`); thêm ca `FIX-02` kiểm tra `\u0000` trên 8 route (`POST /agents`, `POST /platform/orgs`, `POST /projects/:slug/epics`, `POST /support/products/:id/kb/documents`, `GET /support/products/:id/kb/search`, `POST /support/embed/messages` -> `400`, `POST /support/embed/tickets` gồm nested `evidence`, `GET /audit/search?target_type=…`) -> `422`/`400`, không `500` | [redaction.test.ts](../../apps/api/test/integration/redaction.test.ts), [task-search.test.ts](../../apps/api/test/integration/task-search.test.ts) (escape `LIKE`), [support-gateway.test.ts](../../apps/api/test/integration/support-gateway.test.ts) (từ chối `secret_like`) |
| 4 | **Kích thước & nhồi tải** | 4 test | **4/4 PASS** (body JSON > 100 KiB -> `413` trên `/projects`, `/tasks`, `/support/embed/handshake`; JSON lồng sâu 1.500 tầng -> `4xx`; mảng lớn 5.000 / 1.500 phần tử -> `422`; query string 12 KiB -> `4xx`. Tất cả hoàn thành `< 2000ms`, thực tế `< 500ms`, không treo/500) | [github-webhook.test.ts](../../apps/api/test/integration/github-webhook.test.ts) (giới hạn 5 MiB cho webhook và 100 KiB cho `/auth/active-org`) |
| 5 | **Rate limit hiện có** | 2 test | **2/2 PASS** (`GET /support/embed/messages` vượt ngưỡng `messagePerIp` -> `429` + `Retry-After` và không spam `audit_events`; giả mạo đa hop `X-Forwarded-For` + `X-Real-IP` + `Forwarded` trên `GET /auth/github/login` khi `trustedProxies=[]` vẫn bị chặn `429` và audit không lộ IP gốc) | [rbac.test.ts](../../apps/api/test/integration/rbac.test.ts) (`LOGIN_RATE_LIMIT` 5/15 phút + XFF + trusted proxy + hash IP), [support-gateway.test.ts](../../apps/api/test/integration/support-gateway.test.ts), [github-webhook.test.ts](../../apps/api/test/integration/github-webhook.test.ts), [task-activity.test.ts](../../apps/api/test/integration/task-activity.test.ts), [pr-reviews.test.ts](../../apps/api/test/integration/pr-reviews.test.ts) |
| 6 | **Header bảo mật** | 2 API + 4 Web *(cập nhật FIX-03)* | **Web: 4/4 PASS; API: 2/2 PASS (FIX-03 đã khắc phục F-04 phần API)** (Web `next.config.ts` tắt `X-Powered-By`, gắn đủ `securityHeaders` + `CSP` cho route thường và trang 404/500 nội bộ; `proxy.ts` xóa header nội bộ giả mạo `x-embed-route`/`x-nonce`, trả `404` kèm `CSP` `frame-ancestors 'none'` và `Cache-Control: no-store` khi `/embed/*` sai hoặc upstream lỗi; `buildEmbedCsp` chặn injection CRLF/semicolon/wildcard. **FIX-03:** `apps/api/src/security-headers.ts` gắn trực tiếp `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Content-Security-Policy`, `Cross-Origin-Resource-Policy` và `Cache-Control: no-store` mặc định trên mọi response API 200/3xx/4xx/5xx kể cả lỗi parser 400/413) | [security-headers.test.ts](../../apps/api/test/unit/security-headers.test.ts), [security-headers.test.ts (web)](../../apps/web/lib/security-headers.test.ts) |
| 7 | **Lộ thông tin** | 1 test (cộng kiểm tra kèm ở tất cả các nhóm) | **1/1 PASS** (`x-powered-by` không xuất hiện trên 200/400/401/403/404/422/500 của API; mọi phản hồi lỗi kể cả JSON hỏng, `422` `secret_like`, và `500` mô phỏng lỗi PostgreSQL không chứa `postgres://`, stack trace, tên bảng nội bộ, hay secret) | [redaction.test.ts](../../apps/api/test/integration/redaction.test.ts) (redact response + stdout/stderr + `audit_events`), [isolation-regression.test.ts](../../apps/api/test/integration/isolation-regression.test.ts) |
| 8 | **Webhook** | 4 test | **4/4 PASS** (sai thuật toán `sha1=`/`sha512=`/`md5=`, prefix/hex viết hoa, thiếu `X-Hub-Signature-256` chỉ gửi `X-Hub-Signature` -> `400`; body rỗng và JSON không phải object (`[]`, `"string"`, `123`, `true`, `null`) dù chữ ký hợp lệ -> `400`; `X-GitHub-Event`/`X-GitHub-Delivery` chứa SQLi/traversal/overlength -> `400`; replay trùng `delivery_id` với body khác đã ký lại -> `200 duplicate`, không ghi đè payload gốc) | [github-webhook.test.ts](../../apps/api/test/integration/github-webhook.test.ts) (raw bytes HMAC, tampered body `401`, kiểm chữ ký trước `JSON.parse`, thiếu/sai header `400`, replay cùng body khác `delivery_id` + audit `replay_suspected`, 10 request đồng thời, giới hạn 5 MiB, tắt flag `404`, `appId` mismatch `403`) |

**Tổng cộng:**
- API (`apps/api/test/integration/abuse-*.test.ts`): **26 test** (**26 PASS**, **0 `it.fails`**: F-01..F-03 sửa ở `FIX-01` (#173) và mở rộng ở `FIX-02` (#177); F-04 phần API sửa ở `FIX-03` (#176); ban đầu ở P10-01A là 24 test: 20 PASS, 4 `it.fails`).
- Web (`apps/web/lib/abuse-security-headers.test.ts`): **4 test** (**4 PASS**).

---

## 2. Phát hiện theo mức độ (KHÔNG sửa mã chạy theo phạm vi P10-01A)

| ID | Mức độ | Nhóm | Route / Vị trí | Mô tả & Cách tái hiện | Test `it.fails` |
|---|---|---|---|---|---|
| **F-01** | **Medium** *(FIXED in `FIX-01`)* | Input độc hại (3) | `GET /projects/:slug` (và các route project-scoped dùng `verifyProjectScope` tại `apps/api/src/rbac/project-scope.ts`) | Trước đây `verifyProjectScope` truy vấn PostgreSQL `WHERE org_id = $1 AND slug = $2` trước khi validate `SlugSchema` (gây HTTP 500 `22021` với `foo%00bar`). **Đã sửa (`FIX-01`):** validate `projectSlug` bằng `SlugSchema` trước khi truy vấn DB và trả `404` giống hệt slug không tồn tại. | `abuse-input-payload.test.ts` (`it` PASS) |
| **F-02** | **Medium** *(FIXED in `FIX-01`)* | Input độc hại (3) | `GET /tasks/search?q=foo%00bar` (`packages/contracts/src/task.ts` `TaskSearchQuerySchema.q` & `apps/api/src/tasks/task-search.controller.ts`) | Trước đây `TaskSearchQuerySchema.q` chỉ giới hạn `.min(1).max(100)`, cho `\u0000` đi vào `ILIKE` ở PostgreSQL (HTTP 500 `22021`). **Đã sửa (`FIX-01`):** dùng helper `rejectNullBytes` chặn `\u0000` -> `422`. | `abuse-input-payload.test.ts` (`it` PASS) |
| **F-03** | **Medium** *(FIXED in `FIX-01` & `FIX-02`)* | Input độc hại (3) | `POST /projects` (`NameSchema`/`DescriptionSchema` tại `packages/contracts/src/common.ts`) và các schema chuỗi tự do còn lại (`agent.ts`, `org.ts`, `planning.ts`, `support-kb.ts`, `support-gateway.ts`, `support-ticket.ts`, `support-registry.ts`, `task-contract.ts`, `audit-explorer.ts`, `release-manifest.ts`, `run.ts`, `manager.ts`, `pr-review.ts`, `coding.ts`, `agy.ts`, `github-sync.ts`) | Trước đây `NameSchema` và `DescriptionSchema` không chặn `\u0000` (gây HTTP 500 `22021`). **Đã sửa (`FIX-01`):** dùng helper `rejectNullBytes` trong `common.ts` (áp dụng cho `NameSchema`, `DescriptionSchema`, và `task.ts`) -> `422`. **Mở rộng (`FIX-02`):** bọc `rejectNullBytes` cho toàn bộ các schema chuỗi tự do còn lại (bao gồm key/value lồng nhau trong `SupportTicketEvidenceSchema`), có test unit tiếng Việt có dấu + ca tích hợp trên các route đại diện -> `422` (`400` trên `/support/embed/messages`). | `abuse-input-payload.test.ts` (`it` PASS) |
| **F-04** | **Medium** (API: **FIXED — FIX-03**; Web `/api/*`: **FIXED — FIX-05B**; Web `/auth/*`: **FIXED IN CODE — FIX-05C**, chờ release) | Header bảo mật (6) | Toàn bộ API `apps/api/src/bootstrap.ts` (200/3xx/4xx/500) và proxy `/api/*`, `/auth/*` trên Next.js standalone | Trước FIX-03, `bootstrap.ts` chỉ tắt `x-powered-by`, không tự gắn header bảo mật trên response trực tiếp của API. **FIX-03 (08/12/2026):** đã bổ sung middleware `securityHeadersMiddleware` (`apps/api/src/security-headers.ts`) trước mọi middleware khác trong `bootstrap.ts`; test API chuyển sang `it` và **PASS**. **FIX-05B (#297, lên production 0.9.2):** thay rewrite `/api/*` bằng route handler `apps/web/app/api/[...path]/route.ts` trả 502 kèm đủ `securityHeaders`. **FIX-05C (D-2026-12-21-03, chờ release):** tách helper dùng chung `apps/web/lib/api-proxy.ts`, thay rewrite `/auth/*` trong `apps/web/next.config.ts` bằng route handler `apps/web/app/auth/[...path]/route.ts` (trả 502/504 JSON kèm đủ `securityHeaders` khi API down/timeout, giữ nguyên 302 `Location` và mọi `Set-Cookie` OAuth). | `abuse-ratelimit-headers-webhook.test.ts` (PASS), `apps/web/app/api/[...path]/route.test.ts` (PASS), `apps/web/app/auth/[...path]/route.test.ts` (PASS) |

*(Không phát hiện lỗi Critical hay High trong phạm vi các ca kiểm thử tự động.)*

---

## 3. Kiểm tra ngược (Mutation checks — AC-2)

Tất cả các chốt bảo mật được tạm gỡ trên local, chạy test để xác minh test phát hiện đúng (exit code khác 0), sau đó khôi phục hoàn toàn bằng `git checkout -- <file>`:

1. **Tắt kiểm tra `Origin`/CSRF** tại `apps/api/src/rbac/rbac.guard.ts`:
   - Chạy `vitest run test/integration/abuse-auth-csrf-oauth.test.ts --no-file-parallelism` -> **FAIL** (`exit_code: 1`, `expected 403 "Forbidden", got 201 "Created"`). Đã khôi phục.
2. **Tắt kiểm tra `state` OAuth** tại `apps/api/src/auth/auth.controller.ts`:
   - Chạy `vitest run test/integration/abuse-auth-csrf-oauth.test.ts --no-file-parallelism` -> **FAIL** (`exit_code: 1`, callback thiếu `state` đi tiếp tới `completeLogin` trả `500` thay vì `303 /login?error=state`). Đã khôi phục.
3. **Bỏ header `X-Frame-Options: DENY`** tại `apps/web/lib/security-headers.ts`:
   - Chạy `pnpm --filter @aidevteam/web exec vitest run lib/abuse-security-headers.test.ts` -> **FAIL** (`exit_code: 1`, `expected undefined to be 'DENY'`). Đã khôi phục.
4. **Bỏ `app.disable("x-powered-by")`** tại `apps/api/src/bootstrap.ts`:
   - Chạy `vitest run test/integration/abuse-ratelimit-headers-webhook.test.ts --no-file-parallelism` -> **FAIL** (`exit_code: 1`, `expected 'Express' to be undefined`, `Received: "Express"`). Đã khôi phục.

---

## 4. Giới hạn phạm vi kiểm thử

- Bộ test này là **kiểm thử hồi quy bảo mật tự động cục bộ** (Vitest + `supertest` trên NestJS app và PostgreSQL test `127.0.0.1:55432`, cùng kiểm cấu hình/proxy Next.js), **không thay thế kiểm thử xâm nhập thủ công (manual penetration testing)**.
- Chưa kiểm thử hạ tầng thật ngoài repo: cấu hình Nginx Proxy Manager / reverse proxy production, chứng chỉ TLS/HSTS thực tế trên domain công khai, firewall egress/ingress trên VPS, hay quét cổng/hệ điều hành.
- Không chạy trình duyệt Playwright E2E trên môi trường Windows trong tác vụ này.
- GitHub OAuth client được thay bằng fake client trong test (`9000000xx`, `@example.com`) theo đúng quy tắc không gọi mạng ngoài.

---

## 5. Owner cần kiểm tra

1. **Xác nhận sửa F-01 / F-02 / F-03 (`FIX-01` merged #173; `FIX-02` #177 theo quyết định Owner 08/12/2026):**
   - `FIX-01`: Đã thêm `rejectNullBytes` trong `packages/contracts/src/common.ts` (`NameSchema`, `DescriptionSchema`, `task.ts`) và kiểm tra `SlugSchema` trong `verifyProjectScope` (`apps/api/src/rbac/project-scope.ts`).
   - `FIX-02`: Đã mở rộng `rejectNullBytes` cho toàn bộ schema chuỗi tự do còn lại trong `packages/contracts/src/**` (`agent.ts`, `org.ts`, `planning.ts`, `support-kb.ts`, `support-gateway.ts`, `support-ticket.ts` kể cả key/string lồng nhau trong `evidence`, `support-registry.ts`, `task-contract.ts`, `audit-explorer.ts`, `release-manifest.ts`, `run.ts`, `manager.ts`, `pr-review.ts`, `coding.ts`, `agy.ts`, `github-sync.ts`); schema có regex/enum chặt được giữ nguyên. Bổ sung test contracts và ca tích hợp trong `abuse-input-payload.test.ts`.
2. **Quyết định xử lý F-04 (Baseline security headers ở API & proxy `/api/*`, `/auth/*` trên Web):**
   - Owner đã duyệt phương án phòng thủ nhiều lớp cho API ngày 08/12/2026 (`FIX-03`), phần `/api/*` trên web ngày 20/12/2026 (`D-2026-12-20-19` → `FIX-05B` #297, đã lên production 0.9.2), và phần `/auth/*` ngày 21/12/2026 (`D-2026-12-21-03` → `FIX-05C`, đã sửa trong code, chờ release). Cần kiểm tra sau release để xác nhận `KI-008` đã đóng hoàn toàn trên production.
3. **Kiểm tra sau triển khai thực tế:**
   - Khi deploy lên staging/production, chạy `deploy/smoke.sh --public-url https://...` để xác nhận reverse proxy thực tế trả đủ `Strict-Transport-Security`, `X-Content-Type-Options`, `Content-Security-Policy` trên cả `/`, `/api/*`, và trang lỗi `404`/`500`.
4. **Kế hoạch Phần B (P10-01B):**
   - Mở rộng kiểm thử xâm nhập thủ công / đánh giá lại trước go-live cho các tính năng sau Release 0.1 hoặc nếu bật `SUPPORT_GATEWAY_ENABLED=true` / `GITHUB_WEBHOOK_ENABLED=true` ngoài môi trường nội bộ.

---

## P10-01C (0.9.1/0.9.2)

- **File test mới:**
  - [abuse-support-092.test.ts](../../apps/api/test/integration/abuse-support-092.test.ts) (13 ca tích hợp)
  - [abuse-helpers.ts](../../apps/api/test/abuse-helpers.ts) (bổ sung `ensureFakeAbuseUser`, giữ nguyên helper cũ)
- **Phạm vi route 0.9.1/0.9.2:**
  - `support/products/:id/kb/proposals` (`POST`, `GET`, `GET :proposalId`, `POST :proposalId/approve`, `POST :proposalId/reject`) (#296)
  - `support/products/:id/tickets/:ticketId/duplicate-of` (`PUT`, `DELETE`) (#292)
  - `support/products/:id/tickets/:ticketId/status-feedback/publish` (`POST`) (#295)

### Bảng ca test → kết quả thật (`13/13 PASS`)

| # | Nhóm / Ca kiểm thử | Kỳ vọng | Kết quả thật | Ghi chú |
|---|---|---|---|---|
| 1 | **Bốn mắt đề xuất KB** (`POST .../approve`, `POST .../reject`) | Người tạo tự approve hoặc tự reject bị từ chối (`403`), trạng thái giữ `pending`, không ghi audit duyệt | **PASS** (`403` `self_review_forbidden`, `reviewed_by_github_user_id = null`, `0` audit duyệt) | — |
| 2 | **RBAC & CSRF đề xuất KB** | `viewer`/`project_member` bị chặn `403` cả 5 route; `maintainer` (không phải `org_admin`) approve/reject → `403`; chưa đăng nhập → `401`; thiếu/sai `Origin` → `403` | **PASS** (`401`/`403` đúng toàn bộ, trạng thái giữ `pending`) | — |
| 3 | **Khóa trạng thái đề xuất KB** | Approve 2 lần hoặc approve sau khi đã reject → `409`, không ghi audit trùng | **PASS** (`409` `proposal_already_reviewed`, đúng 1 bản ghi audit cho mỗi đề xuất) | — |
| 4 | **Cách ly Cross-org (đủ cả 3 nhóm route)** | User org A thao tác product/proposal/ticket org B (UUID thật) → `404`, không rò dữ liệu (`assertNoInfoLeak`) | **PASS** (`404` trên toàn bộ 15 phép thử cross-org, không lộ marker org B) | — |
| 5 | **`duplicate-of` RBAC & lớp kiểm thứ hai** | `viewer`/`project_member` `PUT`/`DELETE` → `403`; actor chỉ có `support_ticket:read` (thiếu `task:write`) gọi thẳng `SupportTicketsService` → `403` | **PASS** (`403` ở guard HTTP và `ForbiddenException` ở lớp thứ hai trong service, 0 dòng DB) | Chứng minh chốt `task:write` trong service |
| 6 | **`duplicate-of` CSRF & target không hợp lệ** | Thiếu/sai `Origin` → `403`; tự trỏ chính nó → `4xx`; trỏ sang product khác hoặc org khác → `4xx` | **PASS** (CSRF `403`; self-link `400 cannot_link_ticket_to_self`; khác product/org `404`; 0 dòng DB) | — |
| 7 | **`duplicate-of` chuỗi vòng `A→B` rồi `B→A`** | `4xx` hoặc hành vi code hiện có (không 500/treo, ghi rõ) | **PASS theo hành vi hiện có (`200`)** — `GET` chi tiết cả A và B trả `200` bình thường (đọc 1 bước, không đệ quy vô hạn/500) | Xem ghi nhận **O-01** bên dưới |
| 8 | **`status-feedback/publish` RBAC, lớp kiểm thứ hai, CSRF & tamper** | `viewer`/`project_member` → `403`; thiếu `task:write` trong service → `403`; thiếu/sai `Origin` → `403`; sai `expectedDraftSha256` → `409`; chèn `subject`/`body` tự do → `422` | **PASS** (`403`/`409`/`422`, `0` tin nhắn mới trong `support_messages`) | Chứng minh chốt `task:write` trong service |
| 9 | **`status-feedback/publish` khi `supportGateway.enabled = false`** | Không gửi gì ra ngoài, trả mã code hiện có | **PASS (`201`, 0 lệnh `fetch` ra ngoài)** — `/support/embed/messages` vẫn trả `404`, publish chỉ ghi DB nội bộ (`support_messages` + audit) | Xem ghi nhận **O-02** bên dưới |
| 10 | **Payload độc — ID không phải UUID** | Path param & body ID không phải UUID trên cả 8 route → `4xx`, không `500` | **PASS** (`404`/`422`, `assertNoInfoLeak`) | — |
| 11 | **Payload độc — Null byte (`%00`, `\u0000`)** | Null byte trong path, query (`status`), và JSON body (`excerpt`, `duplicateOfTicketId`, `locale`) → `4xx`, không `500` | **PASS** (`404`/`422`, `assertNoInfoLeak`) | — |
| 12 | **Payload độc — Chuỗi 1 MB & query/excerpt vượt ngưỡng** | Chuỗi 1 MB trong body đề xuất KB → `4xx` trong `< 2000ms`; `excerpt` vượt `KB_FEEDBACK_EXCERPT_MAX_CHARS`; `limit`/`offset` âm/vượt biên → `422` | **PASS** (1 MB → `413`; excerpt quá dài & query sai biên → `422`) | — |
| 13 | **Payload độc — Chuỗi giống secret trong `excerpt`** | Token giả dựng lúc chạy (`["gh", "p_"].join("") + ...`) → `422` `secret_like_content`, không lộ vào response hoặc `audit_events` | **PASS** (`422` `secret_like_content`, response & audit sạch) | — |

### Phát hiện & ghi nhận hành vi hiện có (P10-01C)

*(Không phát hiện lỗi Critical, High hay Medium; 0 `it.fails`.)*

- **O-01 (Low / Hành vi hiện có — `duplicate-of` vòng 2 nút):** `SupportTicketsService.setDuplicateOf` (`apps/api/src/support/tickets/support-tickets.service.ts`) chặn tự liên kết `A→A` (`400 cannot_link_ticket_to_self`), nhưng hiện **chưa chặn** vòng `A→B` rồi `B→A` (trả `200 OK` và lưu cả hai dòng). Khác với `task_dependencies` và `agents` đang chặn chu trình bằng `409`. Tuy nhiên các truy vấn đọc chi tiết ticket chỉ đọc 1 bước nên không gây đệ quy vô hạn hay `500`. Đề xuất Owner cân nhắc nếu muốn chặn chu trình ở DB/service bằng `409` ở task cải tiến riêng.
- **O-02 (Info / Hành vi hiện có — `status-feedback/publish` khi gateway tắt):** Route `POST /support/products/:id/tickets/:ticketId/status-feedback/publish` không kiểm tra `supportGateway.enabled` nên vẫn trả `201` khi gateway tắt (ghi tin nhắn `system` vào bảng nội bộ `support_messages` và ghi audit `support_ticket.status_published`, **không** thực hiện cuộc gọi mạng ngoài; widget gateway `/support/embed/*` vẫn trả `404` nên end-user không truy cập được khi gateway tắt).
