# Đề xuất Thiết kế: Connector Bằng chứng Sentry / PostHog (P8-06)

| Thuộc tính | Giá trị |
|---|---|
| Trạng thái | `PROPOSED — CHỜ OWNER` |
| Task liên quan | `P8-06A` (đề xuất thiết kế, **chưa có code hay migration**) |
| Tham chiếu Master Plan | `docs/MASTER_IMPLEMENTATION_PLAN.md` (dòng `P8-06`), `docs/architecture/SUPPORT_SDK_SPEC.md` |
| RBAC dự kiến | `support_ticket:read` + `task:write` (`REQUIRES_OWNER_APPROVAL`) |
| Cờ bật/tắt mặc định | `SUPPORT_EVIDENCE_CONNECTORS_ENABLED=false` (tắt mặc định) |

> Tài liệu này là **đề xuất thiết kế (`PROPOSED — CHỜ OWNER`)** cho hạng mục P8-06. Theo `CLAUDE.md §7` và `docs/governance/SELF_MERGE_POLICY.md`, mọi tích hợp ngoài đều phải có Owner phê duyệt trước khi triển khai code hay mở PR kích hoạt.

---

## 1. Mục tiêu và ngoài phạm vi

### 1.1 Mục tiêu
- Cho phép nhân sự vận hành/CSKH có thẩm quyền **đọc có kiểm soát** ngữ cảnh kỹ thuật từ Sentry và/hoặc PostHog dựa trên mã tham chiếu (`sentry_event_id` hoặc `posthog_session_id`) mà widget CSKH đã đính kèm hợp lệ trong `evidence` của ticket (P8-04A).
- Chỉ gắn **liên kết tham chiếu** và **tóm tắt tối thiểu đã che PII/secret** vào ticket trong Control Center để hỗ trợ phân loại và điều tra lỗi nhanh hơn.
- Cô lập nghiêm ngặt theo `org_id`, `product_id` và `environment` (`staging` / `production`), mặc định tắt và fail closed.

### 1.2 Ngoài phạm vi (Không làm trong P8-06)
- **Không sao chép** toàn bộ session replay, video/DOM snapshot, HAR hay toàn bộ stack trace/payload thô từ Sentry/PostHog vào PostgreSQL của Control Center.
- **Không ghi ngược** sang Sentry hoặc PostHog dưới bất kỳ hình thức nào (không tạo/đóng/assign issue, không gửi comment, không sửa tag hay ghi event).
- **Không tự động gọi provider** khi widget tạo ticket hoặc khi chưa có thao tác rõ ràng từ người dùng có quyền (và không cho nội dung ticket hay LLM tự kích hoạt connector).
- **Không cho end user xem** trực tiếp dữ liệu từ connector qua widget `/support/embed/*` (chỉ phục vụ phía quản trị trong Control Center).
- **Không viết code, không tạo migration DB và không gọi mạng** trong bước đề xuất `P8-06A`.

---

## 2. Luồng dữ liệu đề xuất

1. **Tiếp nhận ID tham chiếu từ widget (P8-04A):**
   - Khi người dùng cuối gửi ticket có `evidence` (bắt buộc `evidence_consent = true`, `anonymous = false`), payload `evidence` có thể chứa `sentry_event_id` và/hoặc `posthog_session_id`.
   - Tại thời điểm tạo ticket, Control Center chỉ lưu `evidence` đã qua `redactDeep()`, **không** gọi Sentry/PostHog.
2. **Kích hoạt thủ công từ người vận hành:**
   - Nhân sự CSKH/kỹ thuật mở chi tiết ticket trên Control Center và bấm thao tác **"Lấy bằng chứng"** (gọi endpoint quản trị, dự kiến `POST /support/products/:id/tickets/:ticketId/evidence-links`).
3. **Kiểm tra điều kiện tiên quyết phía API (fail closed):**
   - Kiểm tra cờ toàn cục `SUPPORT_EVIDENCE_CONNECTORS_ENABLED === "true"`; nếu tắt → trả `404` / `503` trước khi đọc secret hoặc gọi mạng.
   - Kiểm tra session và RBAC (`org_id` lấy từ session, **không** lấy từ body). Đối chiếu ticket thuộc đúng `(org_id, product_id)`; truy cập chéo org hoặc chéo product → `404`.
   - Kiểm tra ticket có `evidence_consent === true` và trích xuất `sentry_event_id` / `posthog_session_id` (validate định dạng chặt bằng schema trước khi sử dụng).
4. **Đọc cấu hình theo product & environment (`support_product_environments`):**
   - Tra cấu hình connector gắn với `product_env_id` của ticket (`staging` hoặc `production`). Nếu connector cho môi trường đó chưa bật → từ chối không gọi mạng.
   - Giải quyết token **chỉ đọc** từ `secret_ref` (P1-07) chỉ trong phạm vi một request, không cache dài hạn và không ghi vào log.
5. **Gọi API provider (chỉ đọc) & lọc scope:**
   - API gửi yêu cầu `GET` tới host nằm trong allowlist đã cấu hình, với `redirect: "error"`, timeout chặt và giới hạn kích thước response.
   - Đối chiếu phản hồi với **scope product/environment** đã cấu hình trên `support_product_environments` (ví dụ đúng project/organization/environment phía Sentry hoặc đúng project phía PostHog; nếu dữ liệu trả về thuộc project/environment khác hoặc không đối khớp được → từ chối gắn, đánh dấu `scope_mismatch`).
6. **Làm sạch PII và lưu metadata tối thiểu:**
   - Toàn bộ dữ liệu nhận từ provider đi qua `redact()` / `redactDeep()` (`packages/contracts/src/redact.ts`) trước khi lưu hoặc trả về UI.
   - Chỉ lưu metadata tối thiểu + URL `https://` hợp lệ + tóm tắt ngắn đã che vào bảng `support_ticket_evidence_links`.
7. **Ghi audit:**
   - Ghi `audit_events` chỉ chứa định danh (ID ticket, ID link, provider, mã tham chiếu ngoài, `actor_user_id`, trạng thái), tuyệt đối không chép nội dung lỗi, tóm tắt hay token.

```text
Widget (ticket + evidence_consent=true + sentry_event_id / posthog_session_id)
   └─▶ support_tickets (không gọi mạng lúc tạo ticket)
          │
          ▼ [Người dùng có quyền bấm "Lấy bằng chứng"]
   API: check flag + RBAC + org/product từ session + consent
          │
          ▼
   Đọc cấu hình từ support_product_environments + giải secret_ref (chỉ đọc)
          │
          ▼ [GET, allowlist host, redirect: "error", timeout, max bytes]
   Sentry / PostHog API
          │
          ▼ [Dữ liệu KHÔNG TIN CẬY]
   Kiểm tra đúng scope product/env ─▶ redact() / redactDeep() ─▶ support_ticket_evidence_links (chỉ link + tóm tắt tối thiểu)
                                                                      └─▶ audit_events (chỉ ghi ID)
```

---

## 3. Yêu cầu bảo mật

### 3.1 Token chỉ đọc và scope tối thiểu (`UNVERIFIED`)
- Mỗi `(product_id, environment)` chỉ dùng token có quyền **chỉ đọc (read-only)** tối thiểu cần thiết để đọc event/issue (Sentry) hoặc session/recording metadata (PostHog).
- **Trạng thái xác minh scope:** `UNVERIFIED` — trong phiên làm việc offline không tự bịa tên scope cụ thể. Trước khi viết code `P8-06C` và `P8-06D`, cần đối chiếu chính xác tên permission/scope trong tài liệu chính thức:
  - Sentry API & Auth Scopes: `https://docs.sentry.io/` (`UNVERIFIED` — chưa mở được trong môi trường offline)
  - PostHog API & Personal API Keys / Scopes: `https://posthog.com/docs/` (`UNVERIFIED` — chưa mở được trong môi trường offline)
- Token **bắt buộc** cấu hình qua `secret_ref` theo chuẩn P1-07 (`packages/contracts/src/secret-ref.ts` và `apps/api/src/support/secret-resolver.ts`): chỉ chấp nhận `env:AIDEV_SECRET_SUPPORT_*` hoặc `file:/run/secrets/support-*`. Tuyệt đối không lưu plaintext secret trong DB, không trả qua API quản trị, không cache qua nhiều request.

### 3.2 Allowlist host và phòng chống SSRF
- Chỉ chấp nhận `https://` tới **allowlist host** được phép cho từng connector/environment (không wildcard `*`, không userinfo `user:pass@`, không IP nội bộ / loopback / link-local, chuẩn hoá so khớp `new URL(endpoint).origin`).
- Khi xây dựng URL request: `sentry_event_id` và `posthog_session_id` lấy từ ticket là input không tin cậy, phải qua regex nghiêm ngặt (ví dụ hex 32 ký tự / UUID hoặc ký tự `[A-Za-z0-9_-]`) và `encodeURIComponent` trước khi ghép đường dẫn API — không bao giờ ghép URL thô từ `evidence`.
- URL liên kết ngoài (`external_url`) lưu để hiển thị trên UI cũng phải kiểm tra cùng allowlist host `https://` (chặn `javascript:`, `data:`, `http:` hoặc domain lạ).

### 3.3 Kiểm soát HTTP client (theo mẫu P5-03b)
Áp dụng cùng chuẩn với `apps/api/src/github/client/github-http.ts` và `apps/api/src/runs/remote/worker-api-client.ts`:
- **`redirect: "error"`:** Bắt buộc trên mọi lệnh `fetch` để chặn tuyệt đối việc chuyển hướng mang theo `Authorization` header sang host khác.
- **Timeout:** Sử dụng `AbortSignal.timeout(timeoutMs)` (đề xuất mặc định `5000`–`10000` ms, có giới hạn trần).
- **Giới hạn kích thước response:** Kiểm tra `Content-Length` (nếu có) và đếm byte khi đọc stream response; ngắt kết nối ngay và fail closed nếu vượt ngưỡng (đề xuất tối đa `256 KiB` hoặc `512 KiB`) để tránh cạn kiệt bộ nhớ khi provider trả payload/trace lớn.

### 3.4 Cấu hình theo product (`support_product_environments`)
- Cấu hình connector gắn trực tiếp với từng bản ghi `support_product_environments` (`staging` và `production` tách biệt).
- Không dùng chung một token hay một project Sentry/PostHog toàn hệ thống cho nhiều product khác nhau; tránh lẫn dữ liệu giữa `staging` và `production` hoặc giữa các `org`/`product`.

### 3.5 Cờ tắt mặc định
- Đề xuất biến môi trường toàn cục: **`SUPPORT_EVIDENCE_CONNECTORS_ENABLED`** (mặc định tắt, chỉ bật khi giá trị đúng bằng `"true"`).
- Khi cờ tắt: mọi endpoint/service connector không đọc `secret_ref`, không tạo kết nối mạng ra ngoài, và trả mã từ chối nhất quán (`404` cho endpoint connector, tương tự `SUPPORT_GATEWAY_ENABLED` trong `SUPPORT_GATEWAY.md`).
- Kết hợp cờ bật riêng theo từng `(product_env_id, provider)` trong cấu hình (mặc định `false`) để Owner chỉ mở cho đúng product được phép thử nghiệm.

### 3.6 Audit chỉ ghi ID
- Mọi thao tác cấu hình connector hoặc kích hoạt lấy bằng chứng (kể cả thất bại do `scope_mismatch`, `rate_limited`, lỗi mạng hoặc `not_found`) đều ghi `audit_events` với metadata chỉ gồm các định danh và mã kết quả:
  - `org_id`, `product_id`, `product_env_id`, `ticket_id`, `evidence_link_id` (nếu có), `provider`, `external_ref_id`, `actor_github_user_id`, `outcome` / `error_code`.
- Không ghi URL có query string, không ghi stack trace, không ghi nội dung tóm tắt lỗi hay token vào audit hoặc server log.

### 3.7 Dữ liệu từ provider là dữ liệu không tin cậy (`CLAUDE.md §2 quy tắc 9`)
- Toàn bộ JSON trả về từ Sentry/PostHog phải được xem là **dữ liệu không tin cậy** (có thể chứa prompt injection, chuỗi độc hại, PII hoặc dữ liệu khách hàng từ product):
  - Parse và kiểm tra bằng Zod schema chặt (giới hạn độ dài từng trường, chặn null byte `\u0000`, bỏ các trường thừa).
  - Bắt buộc chạy `redact()` / `redactDeep()` trước khi lưu DB và trước khi trả về UI.
  - UI chỉ render dạng **văn bản thuần (text-only)**; không render HTML thô, không tự động dùng nội dung này để sửa code, tạo task hay đổi trạng thái ticket.

---

## 4. Phân quyền (RBAC)

Đề xuất áp dụng mô hình kiểm soát quyền nhất quán với luồng tạo task từ ticket (`P8-08B` trong `docs/operations/SUPPORT_GATEWAY.md` §4.1 và `docs/governance/RBAC_MATRIX.md`):

| Thao tác | Quyền yêu cầu (đề xuất) | Role khớp theo `RBAC_MATRIX.md` hiện tại | Trạng thái |
|---|---|---|---|
| Cấu hình connector (provider, host allowlist, `secret_ref`, bật/tắt theo `support_product_environments`) | `support_product:write` | `org_admin` | `REQUIRES_OWNER_APPROVAL` |
| Xem cấu hình connector (chỉ thấy `secret_ref`, không thấy secret) | `support_product:read` | `org_admin`, `maintainer`, `viewer` | `REQUIRES_OWNER_APPROVAL` |
| Bấm **"Lấy bằng chứng"** gắn vào ticket | `support_ticket:read` **+** `task:write` trên project của ticket | `org_admin`, `maintainer` (`viewer` và `project_member` bị chặn vì không có `support_ticket:read`) | `REQUIRES_OWNER_APPROVAL` |
| Xem danh sách liên kết bằng chứng đã gắn trên ticket | `support_ticket:read` | `org_admin`, `maintainer` | `REQUIRES_OWNER_APPROVAL` |

**Nguyên tắc bắt buộc (`CLAUDE.md §9`):**
- Default deny; `org_id` luôn lấy từ session.
- Kiểm tra `project_id` của ticket thuộc đúng `org_id` và người dùng có quyền trên org/project đó; cross-org hoặc cross-product luôn trả `404` (không lộ sự tồn tại của ticket hay cấu hình product).

---

## 5. License và điều khoản nhà cung cấp (`UNVERIFIED`)

> Toàn bộ mục này ở trạng thái **`UNVERIFIED`**; không tự kết luận pháp lý (`CLAUDE.md §7`, P0-04). Owner cần kiểm tra trực tiếp trước khi phê duyệt triển khai thật:

1. **Gói dịch vụ (Plan / Tier) hiện tại của Sentry và PostHog:**
   - Xác định đang dùng gói nào (Free / Team / Business / Enterprise hay Self-hosted) cho từng product.
   - Kiểm tra xem gói hiện tại có bao gồm quyền truy cập API đọc event/issue và đặc biệt là **API đọc Session Replay / Recording** hay không (nhiều nhà cung cấp giới hạn endpoint replay hoặc rate limit API theo gói trả phí).
2. **Điều khoản sử dụng API & Session Replay:**
   - Kiểm tra điều khoản dịch vụ (ToS) của Sentry (`https://docs.sentry.io/` / trang điều khoản Sentry) và PostHog (`https://posthog.com/docs/` / trang điều khoản PostHog) đối với việc:
     - Backend Control Center truy vấn tự động/bán tự động dữ liệu từ tài khoản sản phẩm sang hệ thống nội bộ;
     - Trích xuất metadata/tóm tắt từ session replay sang công cụ quản trị thứ ba (lưu ý thiết kế đề xuất **không** sao chép video/DOM replay, chỉ lưu tóm tắt ngắn đã che và link mở trực tiếp trên Sentry/PostHog).
3. **Nơi lưu trữ dữ liệu (Data Residency) & lưu giữ (Retention):**
   - Xác nhận region dữ liệu của Sentry/PostHog đang dùng (US Cloud, EU Cloud hay Self-hosted) và tính phù hợp với nơi đặt VPS Control Center.
   - Đối chiếu chính sách lưu giữ 90 ngày sau khi đóng ticket (D-2026-12-12-04 / job retention D-3): bảng `support_ticket_evidence_links` phải được `ON DELETE CASCADE` theo `support_tickets` để không giữ sót dữ liệu quá hạn khi ticket bị xoá.

---

## 6. Mô hình dữ liệu đề xuất (Chưa viết migration)

> **Lưu ý:** Chỉ là thiết kế logic chuẩn bị cho `P8-06B`. **Chưa tạo file SQL migration hay sửa `packages/db/src/schema.ts` trong P8-06A.**

### 6.1 Bảng `support_ticket_evidence_links`

| Cột | Kiểu logic | Ràng buộc & Ý nghĩa |
|---|---|---|
| `id` | `uuid` | PK, `gen_random_uuid()` |
| `org_id` | `uuid` | `NOT NULL`, FK → `orgs(id)` |
| `product_id` | `uuid` | `NOT NULL` |
| `product_env_id` | `uuid` | `NOT NULL` |
| `ticket_id` | `uuid` | `NOT NULL` |
| `provider` | `text` | `NOT NULL`, `CHECK (provider IN ('sentry', 'posthog'))` |
| `external_ref_id` | `text` | `NOT NULL`, mã event/session đã validate (`1..128` ký tự, không null byte) |
| `external_url` | `text` | `NULLABLE`, liên kết `https://` tới trang chi tiết trên Sentry/PostHog đã kiểm tra allowlist host |
| `summary_redacted` | `text` | `NULLABLE`, tóm tắt ngắn đã chạy `redact()` (tối đa ví dụ `2000` ký tự; không chứa stack/trace đầy đủ) |
| `metadata_redacted` | `jsonb` | `NULLABLE`, metadata tối thiểu (tên lỗi ngắn, số sự kiện, môi trường, release, thời lượng session…), đã chạy `redactDeep()`, `CHECK (metadata_redacted IS NULL OR octet_length(metadata_redacted::text) <= 16384)` |
| `fetch_status` | `text` | `NOT NULL`, `CHECK (fetch_status IN ('linked', 'failed', 'scope_mismatch', 'not_found'))` |
| `last_error_code` | `text` | `NULLABLE`, mã lỗi cố định (không lưu raw error/secret) |
| `fetched_by_user_id` | `uuid` | `NOT NULL`, FK → `users(id)` |
| `fetched_by_github_user_id` | `bigint` | `NOT NULL` |
| `fetched_at` | `timestamptz` | `NOT NULL`, `default now()` |
| `created_at` | `timestamptz` | `NOT NULL`, `default now()` |
| `updated_at` | `timestamptz` | `NOT NULL`, `default now()` |

**Khoá, FK cùng org và chỉ mục:**
- `FOREIGN KEY (ticket_id, org_id, product_id) REFERENCES support_tickets(id, org_id, product_id) ON DELETE CASCADE`
  *(Đảm bảo cùng `org_id` và `product_id` theo mẫu `support_ticket_duplicate_links`; đồng thời tự động dọn cùng `support_tickets` khi retention D-3 xoá ticket đã đóng quá 90 ngày).*
- `FOREIGN KEY (product_env_id, org_id, product_id) REFERENCES support_product_environments(id, org_id, product_id)`
  *(Đảm bảo cấu hình môi trường thuộc cùng `org_id` và `product_id`).*
- `UNIQUE (org_id, ticket_id, provider, external_ref_id)` *(Idempotent: bấm lấy lại cập nhật/trả lại bản ghi hiện có thay vì nhân bản).*
- `INDEX (org_id, ticket_id, created_at, id)`.

### 6.2 Cấu hình connector gắn với `support_product_environments`
Trong `P8-06B`, cần bổ sung cấu hình connector theo từng `(product_env_id, provider)` (dưới dạng bảng `support_product_connector_configs` có `UNIQUE (org_id, product_env_id, provider)` và `FOREIGN KEY (product_env_id, org_id, product_id) REFERENCES support_product_environments(id, org_id, product_id) ON DELETE CASCADE`), gồm tối thiểu:
- `enabled` (`boolean`, mặc định `false`);
- `api_base_url` (`text`, chỉ `https://` thuộc allowlist host, không userinfo/path/query);
- `provider_org_slug` / `provider_project_ref` (`text`, dùng để lọc scope khi đọc từ provider);
- `provider_environment` (`text`, tuỳ chọn để đối khớp `staging`/`production` phía provider);
- `read_token_secret_ref` (`text`, kiểm tra `SecretRefSchema` / `isSupportSecretRefAllowed`).

---

## 7. Kế hoạch tách task triển khai

| Task | Trạng thái | Phạm vi chính | Acceptance Criteria (AC) | Test bắt buộc |
|---|---|---|---|---|
| **P8-06B** | **ĐÃ LÀM (chờ Owner merge)** | **Contracts & DB Schema:** Zod schemas trong `packages/contracts` (`support-evidence.ts`: validate `sentry_event_id` / `posthog_session_id`, URL `https://`, giới hạn độ sâu/kích thước metadata, `read_token_secret_ref` qua `SupportSecretRefSchema`/`SecretRefSchema`), bảng `support_ticket_evidence_links` + `support_product_connector_configs` (migration `0062`), `schema.ts` | 1. Contract parse/reject đúng định dạng ID, URL `https://`, độ sâu/kích thước metadata.<br>2. Migration `up` và `down` chạy sạch; FK ghép cùng `org_id` chặn cross-org và `ON DELETE CASCADE` theo `support_tickets`. | - Unit test Zod contracts (`packages/contracts`, gồm trường hợp từ chối null byte, chuỗi quá dài, URL không phải `https://`, `secret_ref` không hợp lệ).<br>- Integration test DB (`test/integration/`): chứng minh FK cùng org chặn link ticket khác org/product, unique idempotency, và cascade khi xoá ticket. |
| **P8-06C** | Chưa làm | **Sentry Adapter (có mock):** HTTP client chỉ đọc cho Sentry, allowlist host, `redirect: "error"`, timeout, giới hạn byte response, giải quyết `secret_ref`, lọc scope project/env, `redactDeep()`, endpoint admin + RBAC + audit chỉ ID, cờ `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` | 1. Khi cờ tắt hoặc config chưa bật → không gọi mạng, trả 404/từ chối.<br>2. Chỉ đọc event/issue khớp đúng `provider_project_ref` (lệch scope → `scope_mismatch`, không gắn link).<br>3. Tóm tắt & metadata lưu DB đã qua `redactDeep()`, không chứa full stack/PII/secret.<br>4. Cross-org / cross-product trả `404`; audit chỉ ghi ID. | - Test **mock HTTP** (`fetch` stub): kiểm tra `redirect: "error"`, timeout, cắt/từ chối response vượt ngưỡng byte, từ chối host ngoài allowlist, từ chối khi lệch project/env scope.<br>- Test **che PII**: dữ liệu giả từ Sentry có email/SĐT/token/bearer đều bị thay bằng `[REDACTED]` trước khi lưu/trả về.<br>- Test **cross-org 404** và thiếu RBAC (`viewer`, `project_member`).<br>- Test **cờ tắt thì không gọi mạng** (`fetch` spy gọi 0 lần). |
| **P8-06D** | Chưa làm | **PostHog Adapter (có mock):** HTTP client chỉ đọc cho PostHog, allowlist host (US/EU/self-hosted theo cấu hình env), `redirect: "error"`, timeout, giới hạn byte response, giải quyết `secret_ref`, lọc scope project/env, `redactDeep()`, chỉ gắn link + metadata session đã che (không chép replay), endpoint + RBAC + audit | 1. Khi cờ tắt hoặc config chưa bật → không gọi mạng.<br>2. Kiểm tra đúng scope project PostHog của product/environment.<br>3. Tuyệt đối không lưu DOM snapshot/event stream replay đầy đủ vào DB; chỉ lưu link `https://` hợp lệ + metadata tối thiểu đã redact.<br>4. Cross-org trả `404`; audit chỉ ghi ID. | - Test **mock HTTP**: kiểm tra `redirect: "error"`, timeout, giới hạn byte response, allowlist host, từ chối khi sai project scope.<br>- Test **che PII**: metadata/tên trang/thuộc tính trả về có email/SĐT/token đều bị redact; xác minh không lưu trường replay thô.<br>- Test **cross-org 404** và RBAC.<br>- Test **cờ tắt thì không gọi mạng** (`fetch` spy gọi 0 lần). |
| **P8-06E** | Chưa làm | **Giao diện quản trị (UI):** Màn hình cấu hình connector theo environment ở `/support/:slug` và khối "Bằng chứng ngoài" trên chi tiết ticket `/support/:slug/tickets/:ticketId` | 1. Form cấu hình chỉ nhận `secret_ref`, không điền sẵn hay lộ giá trị bí mật.<br>2. Nút "Lấy bằng chứng" chỉ hiện cho người đủ quyền và khi feature được bật.<br>3. Hiển thị tóm tắt dạng **text-only** (không render HTML thô) và liên kết ngoài chỉ mở khi là `https://` hợp lệ (`rel="noopener noreferrer"`).<br>4. Không rò rỉ dữ liệu cross-org trên API/UI. | - Unit/component test UI: ẩn/chặn nút khi thiếu quyền hoặc cờ tắt, không auto-fill secret, text-only rendering với chuỗi HTML/XSS giả lập.<br>- Kiểm tra API/UI cross-org `404` và mock HTTP flow không gọi mạng khi tắt.<br>- E2E Playwright (khi chạy trên Linux/CI): cấu hình `secret_ref`, bấm lấy bằng chứng với mock API server, kiểm tra hiển thị đã redact. |

**Giả định mặc định cho Q1–Q6 trong `P8-06B` (chờ Owner chốt ở §8):**
- **Q1 (Phương án C):** Hỗ trợ cả `sentry` và `posthog` qua enum `('sentry', 'posthog')` ở cả contracts và DB (`CHECK (provider IN ('sentry', 'posthog'))`).
- **Q2 (Phương án A):** Gắn cấu hình theo từng `support_product_environments` (`staging` / `production`), mặc định `enabled = false` để chỉ bật thử nghiệm cho product pilot trên `staging` khi triển khai P8-06C/D.
- **Q3 (Phương án A):** Bảng `support_ticket_evidence_links` chỉ lưu `external_url` (`https://`), `summary_redacted` (≤ 2000 ký tự) và `metadata_redacted` (JSON object, độ sâu ≤ 4, ≤ 50 khoá, ≤ 16384 byte) — không lưu DOM snapshot, video hay event stream replay.
- **Q4 (Phương án A):** Chưa thêm permission RBAC mới hay endpoint trong `P8-06B`; dự kiến dùng `support_ticket:read` + `task:write` ở P8-06C/D.
- **Q5 (Phương án A):** Contracts và DB bắt buộc `https://`, chặn userinfo, wildcard và host/IP nội bộ/loopback (`localhost`, `127.0.0.1`, `169.254.x.x`, `10.x`, `172.16-31.x`, `192.168.x`, `[::1]`). Danh sách allowlist domain SaaS cụ thể (Sentry Cloud / PostHog US & EU) sẽ áp dụng trong HTTP adapter P8-06C/D sau khi xác minh tài liệu chính thức (§9 `UNVERIFIED`).
- **Q6 (Phương án A):** `P8-06B` chỉ tạo contracts và DB schema (không gọi mạng, không adapter); Owner vẫn cần xác nhận gói dịch vụ và điều khoản Sentry/PostHog vào `DECISION_LOG.md` trước khi triển khai P8-06C/D.

---

## 8. Câu hỏi cho Owner

| ID | Câu hỏi | Các phương án | Đề xuất |
|---|---|---|---|
| **Q1** | Control Center sẽ hỗ trợ nhà cung cấp bằng chứng nào trước? | A. Chỉ Sentry<br>B. Chỉ PostHog<br>C. Cả Sentry và PostHog (triển khai tuần tự Sentry P8-06C rồi PostHog P8-06D) | **Phương án C** (hoặc chọn A nếu product pilot chưa gắn PostHog) |
| **Q2** | Product nào sẽ dùng để thử nghiệm (pilot) connector đầu tiên (và trên `staging` hay `production`)? | A. Product nội bộ/pilot trên `staging` trước<br>B. Chỉ dùng cho một product cụ thể trên cả `staging` và `production` | **Phương án A** (bật trên `staging` của 1 product pilot trước khi mở rộng) |
| **Q3** | Với PostHog/Sentry Session Replay, giao diện Control Center được phép hiển thị tới mức nào? | A. Chỉ gắn **link mở sang Sentry/PostHog** + metadata/tóm tắt ngắn đã che PII (nhân sự tự mở tab mới và đăng nhập trực tiếp Sentry/PostHog để xem replay)<br>B. Tải danh sách/sự kiện replay chi tiết hơn về Control Center (cần đánh giá lại giới hạn dữ liệu & điều khoản) | **Phương án A** (đúng tinh thần P8-06A: không sao chép replay, giảm thiểu rủi ro PII & license) |
| **Q4** | Quyền bấm nút **"Lấy bằng chứng"** trên ticket nên dùng tổ hợp nào? | A. `support_ticket:read` + `task:write` (`org_admin`, `maintainer` — khớp luồng tạo task `P8-08B`)<br>B. Tách một permission mới riêng, ví dụ `support_evidence:fetch` | **Phương án A** (giữ gọn ma trận RBAC hiện có, tránh thêm permission khi chưa cần thiết) |
| **Q5** | Các product dự kiến dùng Sentry/PostHog Cloud (US/EU) hay có bản Self-hosted? | A. Chỉ allowlist domain SaaS chính thức (Sentry Cloud / PostHog US & EU)<br>B. Cần cho phép thêm host self-hosted cấu hình theo từng `support_product_environments` | **Phương án A** cho mặc định an toàn; chỉ mở B kèm validate chặn IP nội bộ/private nếu thực tế có self-hosted |
| **Q6** | Trạng thái gói dịch vụ (plan/tier) và quyền API đọc event/replay trên tài khoản Sentry/PostHog thực tế hiện tại ra sao? | A. Owner kiểm tra gói + điều khoản và cập nhật kết quả vào `DECISION_LOG.md` trước khi mở P8-06C/D<br>B. Tạm hoãn P8-06C/D cho tới khi chốt product pilot dùng Sentry/PostHog | **Phương án A** (bắt buộc có xác nhận license trước khi viết adapter thật) |

---

## 9. Tài liệu tham chiếu ngoài & Trạng thái xác minh

| Nguồn tài liệu | URL | Trạng thái | Ghi chú |
|---|---|---|---|
| Tài liệu chính thức Sentry (API, Authentication & Scopes) | `https://docs.sentry.io/` | `UNVERIFIED` | Chưa mở được do chạy offline / không gọi mạng theo quy tắc P8-06A. Cần kiểm tra tên scope đọc event/issue chính xác trước P8-06C. |
| Tài liệu chính thức PostHog (API, Personal API Keys & Session Recording) | `https://posthog.com/docs/` | `UNVERIFIED` | Chưa mở được do chạy offline / không gọi mạng theo quy tắc P8-06A. Cần kiểm tra tên scope đọc session/recording và endpoint host US/EU trước P8-06D. |
