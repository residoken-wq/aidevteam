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
| 6 | **Header bảo mật** | 1 API (`it.fails`) + 4 Web | **Web: 4/4 PASS; API: 1 `it.fails`** (Web `next.config.ts` tắt `X-Powered-By`, gắn đủ `securityHeaders` + `CSP` cho route thường và trang 404/500 nội bộ; `proxy.ts` xóa header nội bộ giả mạo `x-embed-route`/`x-nonce`, trả `404` kèm `CSP` `frame-ancestors 'none'` và `Cache-Control: no-store` khi `/embed/*` sai hoặc upstream lỗi; `buildEmbedCsp` chặn injection CRLF/semicolon/wildcard. **Phát hiện API không tự gắn header bảo mật trên response 200/404/500**, đánh dấu `it.fails`) | [security-headers.test.ts](../../apps/web/lib/security-headers.test.ts) (`securityHeaders`, phân tách `/embed` vs non-embed, `buildEmbedCsp`, kiểm tĩnh `embed-chat-client.tsx`) |
| 7 | **Lộ thông tin** | 1 test (cộng kiểm tra kèm ở tất cả các nhóm) | **1/1 PASS** (`x-powered-by` không xuất hiện trên 200/400/401/403/404/422/500 của API; mọi phản hồi lỗi kể cả JSON hỏng, `422` `secret_like`, và `500` mô phỏng lỗi PostgreSQL không chứa `postgres://`, stack trace, tên bảng nội bộ, hay secret) | [redaction.test.ts](../../apps/api/test/integration/redaction.test.ts) (redact response + stdout/stderr + `audit_events`), [isolation-regression.test.ts](../../apps/api/test/integration/isolation-regression.test.ts) |
| 8 | **Webhook** | 4 test | **4/4 PASS** (sai thuật toán `sha1=`/`sha512=`/`md5=`, prefix/hex viết hoa, thiếu `X-Hub-Signature-256` chỉ gửi `X-Hub-Signature` -> `400`; body rỗng và JSON không phải object (`[]`, `"string"`, `123`, `true`, `null`) dù chữ ký hợp lệ -> `400`; `X-GitHub-Event`/`X-GitHub-Delivery` chứa SQLi/traversal/overlength -> `400`; replay trùng `delivery_id` với body khác đã ký lại -> `200 duplicate`, không ghi đè payload gốc) | [github-webhook.test.ts](../../apps/api/test/integration/github-webhook.test.ts) (raw bytes HMAC, tampered body `401`, kiểm chữ ký trước `JSON.parse`, thiếu/sai header `400`, replay cùng body khác `delivery_id` + audit `replay_suspected`, 10 request đồng thời, giới hạn 5 MiB, tắt flag `404`, `appId` mismatch `403`) |

**Tổng cộng:**
- API (`apps/api/test/integration/abuse-*.test.ts`): **25 test** (**24 PASS**, **1 `it.fails`** là F-04 chờ Owner; F-01..F-03 đã chuyển sang `it` và pass ở `FIX-01`, thêm ca `FIX-02` pass trên các route còn lại).
- Web (`apps/web/lib/abuse-security-headers.test.ts`): **4 test** (**4 PASS**).

---

## 2. Phát hiện theo mức độ (KHÔNG sửa mã chạy theo phạm vi P10-01A)

| ID | Mức độ | Nhóm | Route / Vị trí | Mô tả & Cách tái hiện | Test `it.fails` |
|---|---|---|---|---|---|
| **F-01** | **Medium** *(FIXED in `FIX-01`)* | Input độc hại (3) | `GET /projects/:slug` (và các route project-scoped dùng `verifyProjectScope` tại `apps/api/src/rbac/project-scope.ts`) | Trước đây `verifyProjectScope` truy vấn PostgreSQL `WHERE org_id = $1 AND slug = $2` trước khi validate `SlugSchema` (gây HTTP 500 `22021` với `foo%00bar`). **Đã sửa (`FIX-01`):** validate `projectSlug` bằng `SlugSchema` trước khi truy vấn DB và trả `404` giống hệt slug không tồn tại. | `abuse-input-payload.test.ts` (`it` PASS) |
| **F-02** | **Medium** *(FIXED in `FIX-01`)* | Input độc hại (3) | `GET /tasks/search?q=foo%00bar` (`packages/contracts/src/task.ts` `TaskSearchQuerySchema.q` & `apps/api/src/tasks/task-search.controller.ts`) | Trước đây `TaskSearchQuerySchema.q` chỉ giới hạn `.min(1).max(100)`, cho `\u0000` đi vào `ILIKE` ở PostgreSQL (HTTP 500 `22021`). **Đã sửa (`FIX-01`):** dùng helper `rejectNullBytes` chặn `\u0000` -> `422`. | `abuse-input-payload.test.ts` (`it` PASS) |
| **F-03** | **Medium** *(FIXED in `FIX-01` & `FIX-02`)* | Input độc hại (3) | `POST /projects` (`NameSchema`/`DescriptionSchema` tại `packages/contracts/src/common.ts`) và các schema chuỗi tự do còn lại (`agent.ts`, `org.ts`, `planning.ts`, `support-kb.ts`, `support-gateway.ts`, `support-ticket.ts`, `support-registry.ts`, `task-contract.ts`, `audit-explorer.ts`, `release-manifest.ts`, `run.ts`, `manager.ts`, `pr-review.ts`, `coding.ts`, `agy.ts`, `github-sync.ts`) | Trước đây `NameSchema` và `DescriptionSchema` không chặn `\u0000` (gây HTTP 500 `22021`). **Đã sửa (`FIX-01`):** dùng helper `rejectNullBytes` trong `common.ts` (áp dụng cho `NameSchema`, `DescriptionSchema`, và `task.ts`) -> `422`. **Mở rộng (`FIX-02`):** bọc `rejectNullBytes` cho toàn bộ các schema chuỗi tự do còn lại (bao gồm key/value lồng nhau trong `SupportTicketEvidenceSchema`), có test unit tiếng Việt có dấu + ca tích hợp trên các route đại diện -> `422` (`400` trên `/support/embed/messages`). | `abuse-input-payload.test.ts` (`it` PASS) |
| **F-04** | **Medium** | Header bảo mật (6) | Toàn bộ API `apps/api/src/bootstrap.ts` (200/404/500) và rewrite error `/api/*` trên Next.js standalone | `bootstrap.ts` chỉ tắt `x-powered-by`, không tự gắn `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy` trên các response trực tiếp của API (`GET /health/live`, `404`, `500`), phụ thuộc hoàn toàn vào reverse proxy ngoài (`deploy/smoke.sh`). Khi thử trực tiếp server build standalone của `apps/web`, route `/api/health/live` khi upstream API lỗi (`500` rewrite error) cũng không được Next.js gắn `nextConfig.headers()`. | `abuse-ratelimit-headers-webhook.test.ts` |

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

1. **Xác nhận sửa F-01 / F-02 / F-03 (`FIX-01` & `FIX-02` — đã triển khai, chờ Owner review PR):**
   - `FIX-01`: Đã thêm `rejectNullBytes` trong `packages/contracts/src/common.ts` (`NameSchema`, `DescriptionSchema`, `task.ts`) và kiểm tra `SlugSchema` trong `verifyProjectScope` (`apps/api/src/rbac/project-scope.ts`).
   - `FIX-02`: Đã mở rộng `rejectNullBytes` cho toàn bộ schema chuỗi tự do còn lại trong `packages/contracts/src/**` (`agent.ts`, `org.ts`, `planning.ts`, `support-kb.ts`, `support-gateway.ts`, `support-ticket.ts` kể cả key/string lồng nhau trong `evidence`, `support-registry.ts`, `task-contract.ts`, `audit-explorer.ts`, `release-manifest.ts`, `run.ts`, `manager.ts`, `pr-review.ts`, `coding.ts`, `agy.ts`, `github-sync.ts`); schema có regex/enum chặt được giữ nguyên. Bổ sung test contracts và ca tích hợp trong `abuse-input-payload.test.ts`.
2. **Quyết định xử lý F-04 (Baseline security headers ở API & lỗi rewrite `/api/*`):**
   - Xác nhận xem việc gắn `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy` chỉ thực hiện tại reverse proxy (Nginx Proxy Manager) đã đủ theo kiến trúc vận hành hay cần gắn thêm trực tiếp trong `apps/api/src/bootstrap.ts` để phòng thủ theo chiều sâu (kể cả trường hợp rewrite `/api/*` gặp `500` hoặc truy cập nội bộ).
3. **Kiểm tra sau triển khai thực tế:**
   - Khi deploy lên staging/production, chạy `deploy/smoke.sh --public-url https://...` để xác nhận reverse proxy thực tế trả đủ `Strict-Transport-Security`, `X-Content-Type-Options`, `Content-Security-Policy` trên cả `/`, `/api/*`, và trang lỗi `404`/`500`.
4. **Kế hoạch Phần B (P10-01B):**
   - Mở rộng kiểm thử xâm nhập thủ công / đánh giá lại trước go-live cho các tính năng sau Release 0.1 hoặc nếu bật `SUPPORT_GATEWAY_ENABLED=true` / `GITHUB_WEBHOOK_ENABLED=true` ngoài môi trường nội bộ.
