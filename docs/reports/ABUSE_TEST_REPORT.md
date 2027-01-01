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

---

## P10-01D (SEC-3/GEM-3/GEM-5)

- **File test mới:**
  - [abuse-provider-secrets.test.ts](../../apps/api/test/integration/abuse-provider-secrets.test.ts) (11 ca tích hợp: **11 PASS**, **0 `it.fails`** — *đã sửa F-05 ở `F05-JSON-ONLY`*)
  - [json-content-type.test.ts](../../apps/api/test/unit/json-content-type.test.ts) (5 ca unit cho `jsonOnlyContentTypeMiddleware` — *thêm ở `F05-JSON-ONLY`*)
- **Phạm vi route (`apps/api/src/provider-accounts/provider-accounts.controller.ts`):**
  - `PUT /provider-accounts/:id/secret`
  - `DELETE /provider-accounts/:id/secret`
  - `PUT /provider-accounts/:id/usage-mode`
- **Ca đã có sẵn (không lặp lại):** [provider-account-secrets.test.ts](../../apps/api/test/integration/provider-account-secrets.test.ts) (`SEC-3`/`GEM-3`: PUT/DELETE thành công, RBAC, step-up thiếu/hết hạn/phiên khác, cross-org, assisted/unapproved/archived/missing KEK, platform admin, notification email) và [provider-account-usage-mode.test.ts](../../apps/api/test/integration/provider-account-usage-mode.test.ts) (`GEM-5`: đổi chế độ `api`/`assisted`, RBAC, step-up thiếu/hết hạn, cross-org, strict body, archived, `provider_mismatch`, audit `provider.usage_mode_set`).

### Bảng ca test → kết quả thật (`11 PASS`, 0 `it.fails` — đã sửa F-05 ở `F05-JSON-ONLY`)

| # | Nhóm / Ca kiểm thử | Kỳ vọng | Kết quả thật | Ghi chú |
|---|---|---|---|---|
| 1 | **Payload — Key rất dài** (`1 MiB`, `100 KiB`, `90 KiB`) | `413` hoặc `422` trong `< 2000ms`, không `500`, không rò rỉ key giả (`sk-test-ABUSE-0000…`) trong error/audit/log, `0` dòng `provider_secrets` | **PASS** (`1 MiB` → `413`, `100 KiB` → `413`, `90 KiB` → `422`; sạch response/audit/log) | — |
| 2 | **Payload — Null byte, ký tự điều khiển, khoảng trắng, sai kiểu dữ liệu & non-JSON (`text/plain`, `application/xml`, JSON hỏng, primitive)** | Mọi biến thể trả `4xx`, không `500`, không rò rỉ key giả trong error/audit/log | **PASS** (`415` cho `text/plain`/`application/xml`, `400` cho JSON hỏng, `422` cho `\u0000`/`\n`/`\r`/`\t`/`\x01`/`\x1b`/`\x7f`/whitespace-only/unicode/sai kiểu; sạch response/audit/log) | — |
| 3 | **Payload — Body `application/x-www-form-urlencoded` (`F-05`)** | Body không phải JSON phải bị từ chối `415` | **PASS (`415` `unsupported_media_type`)** — Đã sửa ở `F05-JSON-ONLY` bằng `jsonOnlyContentTypeMiddleware` | Xem **F-05** bên dưới |
| 3b | **Content-Type JSON-only trên route ghi khác, allowlist & request không body (`F05-JSON-ONLY`)** | `text/plain` & `multipart/form-data` trên `POST /projects`, `POST /provider-accounts` → `415`; `application/json; charset=utf-8` → `201`; allowlist `POST /auth/active-org` form → `303`; `POST /auth/logout` không body → `303` | **PASS (`415` / `201` / `303`)** | Xem kiểm kê allowlist bên dưới |
| 4 | **Đồng thời — 5 `PUT /secret` song song với 5 key khác nhau** | Tất cả `2xx` hoặc `409`; DB chỉ còn đúng `1` dòng `provider_secrets`; `secret_ref` & `GET` `keyHint` khớp và giải mã được đúng key đó | **PASS** (`5/5` `200`; `1` dòng `provider_secrets`; `keyHint` khớp và giải mã đúng) | Khóa hàng `FOR UPDATE` trên `provider_accounts` tuần tự hóa giao dịch |
| 5 | **Đồng thời — `PUT /secret` song song với `DELETE /secret`** | Không `500` (tất cả `2xx`/`409`); trạng thái cuối nhất quán (`configured` + `db:<id>` hoặc `missing` + `null`); `0` hàng mồ côi | **PASS** (`5/5` `200`; trạng thái DB & `GET` khớp; `0` hàng mồ côi) | — |
| 6 | **Đồng thời — 2 `PUT /usage-mode` song song (`api`, `assisted`)** | Không `500`; số dòng audit `provider.usage_mode_set` khớp số lần chuyển trạng thái thành công | **PASS** (`2/2` `200`; số dòng audit khớp `1` hoặc `2` theo thứ tự khóa và khớp `usage_mode` cuối) | Xem ghi nhận **O-03** bên dưới |
| 7 | **Phiên & CSRF — Thiếu/sai `Origin` hoặc giả `Referer` trên `PUT/DELETE secret` & `PUT usage-mode`** | Từ chối `403`, không thay đổi secret hay `usageMode` | **PASS** (`403` cho thiếu `Origin`, `Origin` lạ, `Origin: null`, `Referer` giả; dữ liệu DB nguyên vẹn) | Chốt CSRF dùng `Origin === PUBLIC_BASE_URL` trong `RbacGuard` |
| 8 | **Phiên & step-up — Thu hồi passkey (`DELETE /auth/passkeys/:id`) làm step-up cũ vô hiệu** | Cả phiên thu hồi và phiên khác dùng cùng passkey bị từ chối `403 step_up_required` trên cả 3 route | **PASS** (`403 step_up_required` trên cả 3 route cho cả 2 phiên; secret cũ không bị ghi đè/xóa) | — |
| 9 | **Phiên — Session đã `POST /auth/logout` gọi lại `PUT/DELETE secret` & `PUT usage-mode`** | Từ chối `401` trên cả 3 route, DB nguyên vẹn | **PASS** (`401` trên cả 3 route; secret nguyên vẹn) | — |
| 10 | **IDOR — ID không tồn tại, `../`, `..%2F`, `%00`, `foo%00bar`, `-1`, `-99999`, UUID sai, SQLi** | Trả `404` hoặc `422` trên cả 3 route, không `500`, không rò rỉ | **PASS** (`404` trên mọi biến thể và cả 3 route; `assertNoInfoLeak` sạch) | — |

### Phát hiện theo mức độ (P10-01D — *cập nhật F05-JSON-ONLY*)

*(Không phát hiện lỗi Critical, High hay Medium; 0 `it.fails`.)*

| ID | Mức độ | Nhóm | Route / Vị trí | Mô tả & Cách tái hiện | Test `it` |
|---|---|---|---|---|---|
| **F-05** | **Low** *(ĐÃ SỬA (F05-JSON-ONLY))* | Payload (1) | `PUT /provider-accounts/:id/secret`, `PUT /provider-accounts/:id/usage-mode` và toàn bộ route ghi API (`apps/api/src/bootstrap.ts`) | Trước đây NestJS tự đăng ký `express.urlencoded` toàn cục, khiến `Content-Type: application/x-www-form-urlencoded` trên route API trả `200 OK` thay vì `415`. **ĐÃ SỬA (F05-JSON-ONLY):** Bổ sung `jsonOnlyContentTypeMiddleware` (`apps/api/src/json-content-type.ts`) chạy trước mọi body parser trong `bootstrap.ts`, áp dụng cho `POST`/`PUT`/`PATCH`/`DELETE` có body (`Content-Length > 0` hoặc `Transfer-Encoding`), yêu cầu `Content-Type` là `application/json` (cho phép `; charset=...`) hoặc trả `415` (`{ statusCode: 415, message: "unsupported_media_type" }`), chỉ miễn cho allowlist tường minh khớp đúng method + path. | `abuse-provider-secrets.test.ts` (`it` PASS), `json-content-type.test.ts` (`it` PASS) |

#### Kiểm kê route nhận body không phải JSON / raw body (`F05-JSON-ONLY`)

1. **`POST /auth/active-org`** (`apps/api/src/auth/auth.controller.ts`): nhận form HTML `application/x-www-form-urlencoded` (`apps/web/app/page.tsx`) và `application/json` (`apps/web/app/org-switcher.tsx`) → **Trong allowlist tường minh** (chỉ khớp đúng `POST /auth/active-org`, cho phép `application/x-www-form-urlencoded` và `application/json`).
2. **`POST /webhooks/github`** (`apps/api/src/bootstrap.ts`, `apps/api/src/github/webhook.controller.ts`): đọc raw body (`Buffer`, tối đa 5 MiB) để xác minh chữ ký HMAC-SHA256 trước khi `JSON.parse`, vẫn dùng `Content-Type: application/json` (không miễn non-JSON).
3. **`POST /llm-proxy/v1/messages`** (`apps/api/src/llm-proxy/llm-proxy.ts`): đọc raw body trong middleware để `JSON.parse`, vẫn dùng `Content-Type: application/json` (không miễn non-JSON).
4. **`POST /worker-api/v1/runs/:runId/propose-patch`** (`apps/api/src/bootstrap.ts`): dùng `readLimitedJson` (tối đa 2 MiB), yêu cầu `application/json` (không miễn non-JSON).
5. **Support embed** (`POST /support/embed/handshake`, `POST /support/embed/messages`, `POST /support/embed/tickets` tại `apps/api/src/support/support-embed.controller.ts`): đều nhận `application/json` (không miễn non-JSON).
6. **`POST /auth/logout`** (`apps/api/src/auth/auth.controller.ts`, `apps/web/app/shell-client.tsx`): form HTML không có field dữ liệu (không body / `Content-Length: 0`), không bị middleware chặn.

- **O-03 (Info / Hành vi hiện có — `PUT /usage-mode` no-op không ghi audit):** Theo thiết kế đã kiểm trong `GEM-5` (`provider-account-usage-mode.test.ts`), khi giá trị `usageMode` gửi lên trùng với trạng thái hiện tại, `changeUsageMode` trả `200` và bỏ qua ghi `audit_events` để tránh spam audit. Vì vậy khi chạy đồng thời `(api, assisted)` từ trạng thái `assisted`, số dòng `provider.usage_mode_set` là `1` nếu `assisted` lấy khóa trước (`assisted` là no-op, sau đó `api` chuyển trạng thái) hoặc `2` nếu `api` lấy khóa trước (`assisted -> api -> assisted`), luôn bằng đúng số lần chuyển trạng thái thực tế.

### Kiểm tra ngược (Mutation checks — P10-01D)

Mỗi nhóm chốt bảo mật được tạm gỡ trên local, chạy `TEST_DATABASE_URL=... vitest run test/integration/abuse-provider-secrets.test.ts --no-file-parallelism --reporter=dot` để xác minh test phát hiện đúng (`exit_code: 1`), sau đó khôi phục hoàn toàn bằng `git checkout -- <file>`:

1. **Bỏ `parseOr422(ProviderAccountSecretSetSchema, body)`** tại `apps/api/src/provider-accounts/provider-accounts.controller.ts` (`setSecret`):
   - Kết quả: **FAIL** (`exit_code: 1`, `AssertionError: secret text/plain: expected 500 to be less than 500`). Đã khôi phục.
2. **Echo `value` trong lỗi 422 của `parseOr422`** tại `apps/api/src/validation.ts`:
   - Kết quả: **FAIL** (`exit_code: 1`, `AssertionError: response leaked test secret` ở cả 2 ca payload/no-leak). Đã khôi phục.
3. **Bỏ `FOR UPDATE` trên `provider_accounts`** tại `apps/api/src/providers/provider-secrets.ts` (`setProviderSecret`):
   - Kết quả: **FAIL** (`exit_code: 1`, cả 2 ca đồng thời `5 PUT` và `PUT + DELETE` đều dính HTTP `500` `duplicate key value violates unique constraint "provider_secrets_account_unique"`). Đã khôi phục.
4. **Bỏ ghi audit `provider.usage_mode_set`** tại `apps/api/src/provider-accounts/provider-accounts.controller.ts` (`changeUsageMode`):
   - Kết quả: **FAIL** (`exit_code: 1`, `expected [] to have a length of 2 but got +0`). Đã khôi phục.
5. **Tắt kiểm tra `Origin`/CSRF** tại `apps/api/src/rbac/rbac.guard.ts`:
   - Kết quả: **FAIL** (`exit_code: 1`, `AssertionError: PUT secret (missing Origin): expected 200 to be 403`). Đã khôi phục.
6. **Bỏ xóa `step_up_at`/`step_up_credential_id` khi thu hồi passkey & bỏ `wc.revoked_at IS NULL`** tại `apps/api/src/auth/passkey.service.ts` và `apps/api/src/auth/auth.service.ts`:
   - Kết quả: **FAIL** (`exit_code: 1`, `AssertionError: PUT secret (revoking session): expected 200 to be 403`). Đã khôi phục.
7. **Bỏ `UPDATE sessions SET revoked_at = now()` trong `logout()`** tại `apps/api/src/auth/auth.service.ts`:
   - Kết quả: **FAIL** (`exit_code: 1`, `AssertionError: expected 200 to be 401`). Đã khôi phục.
8. **Bỏ kiểm tra `UUID_RE` / `SlugSchema` trong `resolveAccount`** tại `apps/api/src/provider-accounts/provider-account-secret.service.ts`:
   - Kết quả: **FAIL** (`exit_code: 1`, `AssertionError: PUT secret (non-existent slug) got 500`, lỗi PostgreSQL `invalid input syntax for type uuid`). Đã khôi phục.

### Owner cần kiểm tra (P10-01D)

1. **Quyết định xử lý F-05 (`application/x-www-form-urlencoded` trên API JSON):**
   - **ĐÃ SỬA (F05-JSON-ONLY):** Owner duyệt ngày 27/12/2026; đã chặn body non-JSON trên các route ghi có body (trả `415`), giữ allowlist tường minh cho `POST /auth/active-org` (`application/x-www-form-urlencoded`).

---

## P10-02C (Cách ly tenant 0.10–0.13)

- **File test mới:**
  - [multi-org-regression-2.test.ts](../../apps/api/test/integration/multi-org-regression-2.test.ts) (9 ca tích hợp phủ 8 nhóm endpoint thêm/đổi từ sau P10-02B `#357`).
- **Kết quả chạy:** **9/9 PASS** trên cả 3 lần chạy liên tiếp (`vitest run test/integration/multi-org-regression-2.test.ts --no-file-parallelism --reporter=dot`, `0` `it.fails`, không phát hiện lỗ hổng cách ly tenant mới).

### Bảng kiểm kê endpoint 0.10–0.13 & kết quả kiểm thử

| # | Nhóm (Task) | Endpoint / Bề mặt kiểm kê | Kiểm tra cách ly đã chạy | Kết quả thật |
|---|---|---|---|---|
| 1 | **Provider secret org/platform** (`SEC-3`, `GEM-3`) | `PUT /provider-accounts/:id/secret`, `DELETE /provider-accounts/:id/secret`, `PUT /platform/orgs/:orgSlug/provider-accounts/:id/secret`, `DELETE /platform/orgs/:orgSlug/provider-accounts/:id/secret`, `GET /provider-accounts`, `GET /provider-accounts/:slug` | Org A + step-up gọi UUID/slug của Org B → `404`; slug trùng tên chỉ tác động Org A; query `org_id` bị bỏ qua/chặn `422`; body `org_id`/`project_id` → `422`; `org_admin` gọi `/platform/orgs/...` → `403`; platform admin lệch `:orgSlug` vs `:id` → `404`; FK `provider_secrets_account_same_org_fk` (`23503`) | **2/2 PASS** |
| 2 | **Usage mode** (`GEM-3`, `GEM-5`) | `PUT /provider-accounts/:id/usage-mode`, `POST /provider-accounts` | Org A + step-up đổi UUID/slug Org B → `404`; slug `google` trùng tên chỉ đổi Org A (Org B giữ `assisted`); `POST` bỏ qua query `org_id`; body `org_id`/`project_id` → `422` | **1/1 PASS** |
| 3 | **Passkey / WebAuthn & step-up** (`SEC-2`) | `GET /auth/passkeys`, `POST /auth/passkeys/registration/options`, `POST /auth/passkeys/registration/verify`, `DELETE /auth/passkeys/:id`, `POST /auth/step-up/options`, `POST /auth/step-up/verify`, `@RequireRecentStepUp()` | User B không liệt kê được passkey User A, không dùng được challenge/credential của User A (`400`), có step-up riêng vẫn nhận `404` khi `DELETE` passkey User A; session khác của User A nhận `403 step_up_required`; session đã step-up ở Org A không sửa được tài nguyên Org B (`404`, hoặc `403` nếu multi-org chỉ có quyền `viewer` ở Org B); body `org_id` → `422` | **1/1 PASS** |
| 4 | **Model agent** (`GEM-6`, `AGT-1`) | `GET /agent-models`, `POST /agents`, `PATCH /agents/:slug` | `GET /agent-models` từ chối `401`/`403` khi thiếu phiên/role, bỏ qua `?org_id`/`?project_id`; `POST`/`PATCH /agents` gắn `providerAccountSlug` của Org B → `422 provider_account_not_licensed`; body `org_id` → `422` | **1/1 PASS** |
| 5 | **Ngân sách & chuyển org** (`MO-15`) | `GET /budgets`, `GET /auth/me` (`memberships`), `POST /auth/active-org` | `GET /budgets?org_id=<beta>` chỉ trả `orgBudgets`/`accountBudgets` của Org A; `project_member` → `403`; `GET /auth/me` không lộ Org B; `POST /auth/active-org` sang Org B không có quyền → `403` + audit `rbac.denied`; tài khoản multi-org chuyển org cập nhật đúng phạm vi | **1/1 PASS** |
| 6 | **LLM proxy / `sdk_agent` run token** (`SDK-1`) | `POST /worker-api/v1/instances/:instanceId/claim` (`sdk_agent`), `POST /llm-proxy/v1/messages` | Runner Org B claim trên instance Org A → `404`; Org B ngoài `DEFAULT_BUDGET_ORG` claim `sdk_agent` → `{ run: null }`; `runToken` Org B gọi proxy → `403 sdk_agent_disabled_for_org`; `runToken` Org A gửi `?org_id=` (`400`) hoặc header/body giả `org_id`/`run_id` chỉ tính vào `provider_usage` Org A và không chạm key Org B; dùng chéo token runner/proxy/Bearer → `401`; Org B complete/cancel run Org A → `404`; FK `run_llm_tokens_run_same_org_fk` & `provider_usage_run_same_org_fk` (`23503`) | **1/1 PASS** |
| 7 | **Tool approvals & run events** (`SDK-2a`) | `POST /worker-api/v1/runs/:runId/tool-approvals`, `GET /worker-api/v1/runs/:runId/tool-approvals/:approvalId`, `POST /worker-api/v1/runs/:runId/events`, `GET /runs/:id/tool-approvals`, `GET /tool-approvals`, `POST /runs/:id/tool-approvals/:approvalId/decision`, `GET /runs/:id/events`, `GET /runs/:id/events/stream` | Worker API chéo org/instance/approval → `404` + `worker_api.cross_org_denied`; Session API đọc/duyệt/SSE trên run hoặc approval Org B → `404`; inbox `GET /tool-approvals?org_id=<beta>` lọc đúng Org A; query/body `org_id`/`project_id` trên schema `.strict()` → `422`; FK `run_tool_approvals_run_same_org_fk` & `run_events_run_same_org_fk` (`23503`) | **1/1 PASS** |
| 8 | **Múi giờ theo org** (`MO-09`) | `GET /auth/me`, `GET /usage`, `GET /budgets`, `GET /releases/calendar` | Org A (`Asia/Ho_Chi_Minh`) và Org B (`UTC`) đọc đúng múi giờ của org trong session tại mốc chuyển tháng `2026-11-30T17:30:00Z`; query `?org_id=`/`?timezone=` bị bỏ qua (`/auth/me`, `/budgets`) hoặc bị từ chối bởi schema `.strict()` (`/usage` `400`, `/releases/calendar` `422`) | **1/1 PASS** |

### Kiểm tra ngược (Mutation checks — P10-02C)

Mỗi chốt `org_id` được tạm bỏ cục bộ, chạy `vitest run test/integration/multi-org-regression-2.test.ts --no-file-parallelism --reporter=dot` để xác nhận bộ test phát hiện lỗi (`exit_code: 1`), sau đó khôi phục hoàn toàn bằng `git checkout -- <file>`:

1. **Bỏ `org_id = $1` trong `ProviderAccountSecretService.resolveAccount`** (`apps/api/src/provider-accounts/provider-account-secret.service.ts`):
   - Kết quả: **FAIL** (`exit_code: 1`, Group 1 lỗi ở `DELETE /provider-accounts/shared-sec3-acct/secret`: trả `404` thay vì `200` do tìm nhầm bản ghi Org B). Đã khôi phục.
2. **Bỏ `org_id = $1` trong `ProviderAccountsController.findByIdOrSlug`** (`apps/api/src/provider-accounts/provider-accounts.controller.ts`):
   - Kết quả: **FAIL** (`exit_code: 1`, Group 2 `PUT /provider-accounts/:betaSharedId/usage-mode` trả `422` thay vì `404`). Đã khôi phục.
3. **Bỏ `org_id = $1` trên truy vấn `provider_accounts` trong `BudgetsService.getOrgBudgets`** (`apps/api/src/budgets/budgets.service.ts`):
   - Kết quả: **FAIL** (`exit_code: 1`, Group 5 `GET /budgets` làm lộ `beta-secret-budget-acct` sang Org A). Đã khôi phục.
4. **Bỏ `a.org_id = $1` trong `RunAgentController.inbox`** (`apps/api/src/runs/run-agent.controller.ts`):
   - Kết quả: **FAIL** (`exit_code: 1`, Group 7 `GET /tool-approvals` làm lộ `betaApprovalId` vào inbox Org A). *(Ghi chú: riêng `loadRunInOrg` tại `run-agent.service.ts` có lớp phòng thủ kép `verifyProjectScope`, nên bỏ `r.org_id = $1` đơn lẻ ở `loadRunInOrg` vẫn bị `verifyProjectScope` chặn ở `404`.)* Đã khôi phục.
5. **Bỏ `org_id = $2` trong `WorkerApiController.requireRunInOrg`** (`apps/api/src/runs/worker-api.controller.ts`):
   - Kết quả: **FAIL** (`exit_code: 1`, Group 6 runner Org B hoàn thành được run Org A với `200` thay vì `404`, và Group 7 thiếu sự kiện audit `worker_api.cross_org_denied`). Đã khôi phục.

### Owner cần kiểm tra (P10-02C)

- Không phát hiện lỗ hổng cách ly tenant mới nào trên bề mặt API `0.10–0.13` (`0` ca `it.fails`). Tiếp tục giữ `multi-org-regression-2.test.ts` trong CI `test:integration` và bổ sung ca mới khi phát sinh endpoint sau `0.14`.

---

## P10-01F (Evidence connector Sentry — P8-06C)

- **File test mới:**
  - [abuse-support-evidence.test.ts](../../apps/api/test/integration/abuse-support-evidence.test.ts) (13 ca tích hợp, `fetch` luôn bị stub, không gọi mạng thật)
- **Phạm vi route (P8-06C, `SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true`):**
  - `support/products/:id/environments/:envId/connectors/sentry` (`GET`, `PUT`)
  - `support/products/:id/tickets/:ticketId/evidence-links` (`GET`, `POST`)
- Không lặp lại các ca đã có ở `support-evidence.test.ts` (7 ca) và `sentry-client.test.ts` (unit).

### Bảng ca test → kết quả thật (`13/13 PASS`, 0 `it.fails`)

| # | Nhóm / Ca kiểm thử | Kỳ vọng | Kết quả thật |
|---|---|---|---|
| 1 | **PUT — `api_base_url` kiểu SSRF** (26 biến thể: `http:`, `localhost`, `127.0.0.1`, `169.254.169.254`, `10.x`, `[::1]`, userinfo, wildcard, path/query/fragment, `/` cuối, punycode, ký tự Cyrillic giống `y`, `sentry.io.evil…`, `de.sentry.io`, `HTTPS://SENTRY.IO`, `:443`, `:8443`, khoảng trắng/xuống dòng, `file:`, `javascript:`, `//sentry.io`, rỗng, > 255 ký tự) | `422`, không có dòng config, `fetch` 0 lần | **PASS** |
| 2 | **PUT — `secret_ref` injection** (18 biến thể: `env:AIDEV_SECRET_FOO` thiếu `SUPPORT_`, chữ thường, `env:PATH`, `file:/run/secrets/../etc/passwd`, `support-../..`, `file:/etc/shadow`, `db:`, khoảng trắng/xuống dòng/null byte/`;`, token giả dạng plaintext, rỗng, number/null/array/object) | `422`, response không echo token hay `/etc/`, không có dòng | **PASS** |
| 3 | **PUT — field quá dài/thừa, sai kiểu body, non-JSON** | slug/ref/env vượt biên hoặc có `../`, `/`, `%2F`, null byte; `org_id`/`product_id`/`id`/`provider`/`read_token` thừa; body mảng; `__proto__` → `422`; body > 100 KB → `413`; `text/plain`, form, XML → `415` | **PASS** (không có dòng, không ô nhiễm prototype) |
| 4 | **PUT — xác thực, CSRF, RBAC** | không session `401`; thiếu/sai `Origin` `403`; `viewer`/`maintainer` `403` | **PASS** (không có dòng) |
| 5 | **PUT/GET — cross-org, lệch cặp product/env, ID không phải UUID** | `404` cho cả 8 tổ hợp (Org A ↔ Org B, product A2 + env A1, `not-a-uuid`, `..%2F..%2Fetc`, UUID không tồn tại) | **PASS** (không có dòng ở cả 3 env) |
| 6 | **PUT — product `archived`** | `409 support_product_archived`, dòng cũ giữ nguyên, `GET` vẫn đọc được | **PASS** |
| 7 | **POST — `sentry_event_id` sai dạng trong evidence của ticket** (16 biến thể ghi thẳng vào DB, bỏ qua schema embed: `../`, `%2F`, `/../`, không phải hex, 33/31 ký tự, `{uuid}`, khoảng trắng, `\n`, `?x=1`, rỗng, number/null/array/object) | `422 invalid_sentry_event_id`, `fetch` 0 lần, 0 evidence link, audit `evidence_fetch_failed` với `external_ref_id = null` | **PASS** |
| 8 | **POST — giả mạo body** (`posthog`, thêm `sentry_event_id`, `external_ref_id`, `api_base_url`, `org_id`, `{}`, mảng; `text/plain`) | `422` / `415`, `fetch` 0 lần | **PASS** |
| 9 | **POST — chuẩn hoá & idempotent** (chữ hoa, dạng UUID, 4 POST đồng thời) | cùng 1 dòng (`external_ref_id` hex thường), lần đầu `201`, sau đó `200`, URL gọi luôn là `https://sentry.io/api/0/projects/<org>/<project>/events/<hex>/` | **PASS** (1 dòng, 8 lần gọi đúng URL, không `500`) |
| 10 | **POST — lệch scope** (`projectID` có số 0 đầu, có khoảng trắng, project khác; tag `environment` khác hoa thường, khác giá trị, trùng 2 giá trị, `null`, thiếu, key `Environment`) | `scope_mismatch`, `summary`/`metadata`/`external_url` = `null`, xoá cả evidence đã link trước đó, không lưu tiêu đề/PII; `projectID` dạng number → `failed`/`invalid_response` | **PASS** |
| 11 | **POST — payload upstream độc** | tiêu đề ~9 KB kèm email/SĐT/CCCD/token GitHub/JWT/URL có mật khẩu → cắt ≤ 2000 ký tự và redact; tiêu đề > 10 000 ký tự, null byte ở title/platform/tag, 201 tag, tag value là object, `projectID` 65 ký tự → `failed`/`invalid_response`; JSON lồng 60 tầng, `user`/`entries`/`contexts` bị loại, `metadata_redacted` đúng 6 key, `groupID` chứa email → không tạo `external_url`; HTML/script giữ dạng text trong JSON | **PASS** (không có null byte trong DB) |
| 12 | **POST — upstream 3xx** (`301/302/303/307/308` có `Location` tới `169.254.169.254`) và lỗi `fetch` kiểu undici "unexpected redirect" | `failed`/`redirect_blocked`, `fetch` 1 lần với `redirect: "error"`, không đi theo `Location`, dòng đã `linked` trước đó bị ghi đè, không còn tiêu đề cũ | **PASS** |
| 13 | **Audit chỉ chứa ID** (`support_connector.configured`, `support_ticket.evidence_linked`, `support_ticket.evidence_fetch_failed`, `security.secret_like_rejected`) | key metadata nằm trong allowlist ID/mã lỗi; không có `sentry.io`, `http`, token, `secret_ref`, `Bearer`, tiêu đề, PII, `<script`, `etc/passwd`, org slug Sentry | **PASS** |

### Kiểm tra ngược (Mutation checks — P10-01F)

Sửa tạm `apps/api/src/support/evidence/sentry-client.ts`, chạy lại file test, rồi khôi phục bằng `git checkout -- <file>`:

1. **Bỏ `redact()` trên tiêu đề** (`buildRedactedSentryEvidence`): **FAIL** ca 11. Đã khôi phục.
2. **Bỏ chặn status 3xx** (`fetchEvent`): **FAIL** ca 12. Đã khôi phục.
3. **Nới so khớp `projectID`** (trim và bỏ số 0 đầu): **FAIL** ca 10. Đã khôi phục.

### Ghi nhận (P10-01F)

*(Không phát hiện lỗi Critical/High/Medium; 0 `it.fails`; không sửa `src`.)*

- **O-03 (Info):** `checkSentryScope` không so `eventID` trong response với event ID đã yêu cầu. Response vẫn phải khớp `projectID` và `environment`, và `metadata_redacted.eventID` được lưu theo giá trị upstream trả về. Rủi ro thấp vì nguồn là Sentry trong allowlist. Có thể thêm phép so khớp ở một task cải tiến riêng nếu Owner muốn.
- **O-04 (Info):** Một lần fetch lỗi (`redirect_blocked`, `invalid_response`, `scope_mismatch`) ghi đè dòng đã `linked` trước đó và xoá `summary`/`metadata`. Hành vi này fail closed và đúng thiết kế upsert hiện tại.
- **O-05 (Info):** Tiêu đề chứa HTML/script được lưu nguyên dạng text (đã redact PII). UI phải render như text (React mặc định escape). Đã grep `apps/web`: không có `dangerouslySetInnerHTML`; `external-evidence-section.tsx` hiển thị trường này bằng JSX text.

### Owner cần kiểm tra (P10-01F)

- Xem O-03: có cần bắt buộc `eventID` trong response trùng event ID đã yêu cầu không.

---

## P10-01C bổ sung sau 0.16.1 (Ticket actions, Docs drafts, `GET /agents/:id/versions` & Tổng hợp ở `HEAD`)

### Tổng hợp số ca đo ở `HEAD`

Lệnh đếm:

```powershell
node -e 'const fs=require("fs"); const files=fs.readdirSync("apps/api/test/integration").filter(f=>f.startsWith("abuse-")&&f.endsWith(".test.ts")).sort(); let api=0; for(const f of files){const s=fs.readFileSync("apps/api/test/integration/"+f,"utf8"); const n=(s.match(/\bit\s*\(/g)||[]).length; const nf=(s.match(/\bit\.fails\s*\(/g)||[]).length; api+=n+nf; console.log(f,n,nf);} const w=(fs.readFileSync("apps/web/lib/abuse-security-headers.test.ts","utf8").match(/\bit\s*\(/g)||[]).length; console.log({api,web:w,total:api+w});'
```

| File test | Phạm vi | Số ca `it` | `it.fails` | Kết quả |
|---|---|---:|---:|---|
| [abuse-assisted-runs.test.ts](../../apps/api/test/integration/abuse-assisted-runs.test.ts) | Assisted runs (`0.16.0` / `#473`) | 7 | 0 | **7/7 PASS** |
| [abuse-auth-csrf-oauth.test.ts](../../apps/api/test/integration/abuse-auth-csrf-oauth.test.ts) | Phiên, CSRF & OAuth (`P10-01A`) | 6 | 0 | **6/6 PASS** |
| [abuse-docs-drafts.test.ts](../../apps/api/test/integration/abuse-docs-drafts.test.ts) | Docs drafts (`0.16.0` + bổ sung `P10-01C`) | 8 | 0 | **8/8 PASS** |
| [abuse-input-payload.test.ts](../../apps/api/test/integration/abuse-input-payload.test.ts) | Input độc hại, null byte, kích thước & `GET /agents/:id/versions` (`P10-01A` + `P10-01C`) | 12 | 0 | **12/12 PASS** |
| [abuse-provider-secrets.test.ts](../../apps/api/test/integration/abuse-provider-secrets.test.ts) | Provider secrets & usage-mode (`P10-01D`) | 11 | 0 | **11/11 PASS** |
| [abuse-ratelimit-headers-webhook.test.ts](../../apps/api/test/integration/abuse-ratelimit-headers-webhook.test.ts) | Rate limit, headers API, lộ thông tin & webhook (`P10-01A`) | 9 | 0 | **9/9 PASS** |
| [abuse-support-092.test.ts](../../apps/api/test/integration/abuse-support-092.test.ts) | Support KB proposals, `duplicate-of`, `status-feedback/publish` (`0.9.1/0.9.2`) | 13 | 0 | **13/13 PASS** |
| [abuse-support-evidence.test.ts](../../apps/api/test/integration/abuse-support-evidence.test.ts) | Support Sentry evidence connector (`P8-06C`) | 13 | 0 | **13/13 PASS** |
| [abuse-support-ticket-actions.test.ts](../../apps/api/test/integration/abuse-support-ticket-actions.test.ts) | Ticket actions sau `0.16.1`: `status`, `hotfix` (`POST`/`DELETE`), `fix-verification` (`GET`/`POST`), `answer-suggestion` (`P10-01C`) | 5 | 0 | **5/5 PASS** |
| [abuse-security-headers.test.ts](../../apps/web/lib/abuse-security-headers.test.ts) | Security headers & CSP trên Web (`P10-01A`) | 4 | 0 | **4/4 PASS** |
| **Tổng cộng (`HEAD`)** | **10 file (`9` API + `1` Web)** | **88** | **0** | **88/88 PASS** |

### Chi tiết ca mới bổ sung ở `P10-01C`

1. **[abuse-support-ticket-actions.test.ts](../../apps/api/test/integration/abuse-support-ticket-actions.test.ts) (5 ca mới):**
   - **Ca 1 — Auth, RBAC, lớp kiểm `task:write`, CSRF & cách ly cross-org/cross-project:** Kiểm đủ `401` (chưa đăng nhập), `403` (`viewer`, `project_member` kể cả khi có `project_assignments` `write`, `no_role`), `ForbiddenException` ở service cho `linkTicketHotfix`, `unlinkTicketHotfix`, `recordFixVerification`, `suggestAnswer` khi thiếu `task:write`, `403` CSRF (`thiếu Origin`, `Origin` lạ, `Origin: null`, giả `Referer` không có `Origin`), và `404` cho cross-org + cross-project cùng org trên cả 6 route (`status`, `hotfix POST/DELETE`, `fix-verification GET/POST`, `answer-suggestion`).
   - **Ca 2 — Payload độc, trường lạ, kiểu sai, null byte, chuỗi/body quá dài, non-JSON & UUID sai:** Kiểm `org_id`, `verified_by`, `status`/`closed_at`/`requiresHuman` giả, sai kiểu dữ liệu, JSON primitive, `\u0000` trong body & `%00` trong path, chuỗi vượt ngưỡng (`reason` > 500, `query` vượt `SUPPORT_ANSWER_QUERY_MAX_CHARS`), body > 100 KiB (`413`), `text/plain` / `application/x-www-form-urlencoded` / `application/xml` (`415`), JSON hỏng (`400`), path traversal & SQLi -> trả `4xx`, không `500`, không đổi DB, `0` lượt gọi Claude.
   - **Ca 3 — Chèn chỉ dẫn ở `answer-suggestion`:** Chèn `</untrusted_task_data>` + lệnh/URL lạ vào cả tiêu đề/mô tả ticket và `query`; xác nhận mô tả ticket không lọt vào prompt, `query` nằm trong `<untrusted_task_data>` với thẻ đóng được escape `<\/untrusted_task_data>`, và đầu ra giả chứa trích dẫn bịa (`kb-fabricated-doc`), trích dẫn dạng URL (`https://evil.example.com/kb`), trường lệnh/ghi đè (`command`, `requiresHuman: false`), chuỗi lệnh không phải JSON, hoặc `\u0000` đều bị từ chối `422 invalid_model_output` (`provider_usage` = `failed`, ghi audit `support_ticket.answer_rejected`); đầu ra có token giả bị redact và luôn giữ `requiresHuman: true`.
   - **Ca 4 — Gửi đồng thời thao tác mâu thuẫn:** (1) `open -> closed` + `fix-verification (fixed)` đồng thời; (2) `closed -> open` + `fix-verification (fixed)` đồng thời; (3) `open -> closed` + `open -> triaged` đồng thời; (4) gắn 2 hotfix khác nhau đồng thời; (5) gắn + gỡ hotfix đồng thời -> kết quả DB nhất quán, không deadlock/`500`, mỗi thay đổi có đúng 1 dòng audit.
   - **Ca 5 — Chuỗi giống secret/PII trong lý do:** Token GitHub, Anthropic key, URL có mật khẩu, email, SĐT, CCCD, JWT trong `reason` (`status` đóng & mở lại, `fix-verification` `not_fixed`) và `query` (`answer-suggestion`) đều bị redact, không xuất hiện nguyên văn trong response, DB hay `audit_events`.
2. **[abuse-docs-drafts.test.ts](../../apps/api/test/integration/abuse-docs-drafts.test.ts) (+2 ca → 8 ca):**
   - Bổ sung fuzzing payload (`org_id`/`reviewed_by`/`state`/`status` lạ trên `review`, sai kiểu, `\u0000`, chuỗi/body > 100 KiB `413`, non-JSON `415`, JSON hỏng `400`, `Origin: null` & giả `Referer`, `%00`/traversal/SQLi ở `:slug` & `:id`) trên `generate`/`review`/`publish`.
   - Bổ sung ca chèn `</untrusted_task_data>` + secret vào tiêu đề/`head_ref` PR ở `generate`, xác nhận escape `<\/untrusted_task_data>`, redact secret trước khi gửi Claude, từ chối đầu ra có `state: "PUBLISHED"` (`422 invalid_model_output`), và ép giữ `state: "DRAFT"` + `DOCS_DRAFT_STATUS_BANNER`.
3. **[abuse-input-payload.test.ts](../../apps/api/test/integration/abuse-input-payload.test.ts) (+1 ca → 12 ca):**
   - Bổ sung kiểm thử lạm dụng cho `GET /agents/:id/versions`: `401` khi thiếu phiên, `404` với `%00`/traversal/SQLi/UUID không tồn tại, `422` với `limit`/`offset` âm/vượt ngưỡng/chuỗi/null-byte/`org_id`, kiểm tra `nosniff` và `assertNoInfoLeak`.

### Ghi nhận hành vi thiết kế (`P10-01C`)

*(Không phát hiện lỗi Critical/High/Medium; 0 `it.fails` mới.)*

- **O-06 (Info — `answer-suggestion` chỉ lọc trích dẫn & schema, không chặn URL/lệnh thuần trong chuỗi `answer`):** `SupportAnswerService` (`apps/api/src/support/tickets/support-answer.service.ts`) ép đầu ra JSON khớp `SupportAnswerModelOutputSchema.strict()`, yêu cầu mọi `citations` nằm trong danh sách `kbExcerpts` đã gửi (từ chối URL/trích dẫn lạ bằng `422 invalid_citations`), chạy `redact()` trên `answer`, và gắn `requiresHuman: true` (chỉ nhân viên xem và tự gửi). Chuỗi `answer` thuần text không chạy regex chặn URL/lệnh bổ sung; điều này đúng với thiết kế hiện có.
