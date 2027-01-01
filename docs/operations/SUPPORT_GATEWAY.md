# Vận hành Support Gateway (P8-02A)

> Áp dụng cho phần backend của Support Widget & Product Registry (`apps/api/src/support/*`, migration `0039_support_registry`).
> Đặc tả giao thức xem tại [SUPPORT_SDK_SPEC.md](../architecture/SUPPORT_SDK_SPEC.md) và [ADR-006](../architecture/ADR-006-support-widget-identity.md).

---

## 1. Bật / tắt Support Gateway

Toàn bộ route công khai `/support/embed/**` **tắt mặc định**. Khi `SUPPORT_GATEWAY_ENABLED` khác `"true"`, mọi request tới `/support/embed/**` trả về `404 Not Found` trước khi chạm rate limit hay DB.

```env
SUPPORT_GATEWAY_ENABLED=true
SUPPORT_RETENTION_ENABLED=true
```

`api` từ chối khởi động nếu `SUPPORT_GATEWAY_ENABLED=true` mà `SUPPORT_RETENTION_ENABLED` khác `"true"` (D-2026-12-12-03: chỉ bật gateway khi job xoá D-3 đã bật, xem mục 5.1).

Các route quản trị phía người vận hành (`/support/products`, `/projects/:slug/support-product*`) chạy sau session + RBAC chuẩn của Control Center và luôn yêu cầu quyền `support_product:read` hoặc `support_product:write`.

---

## 2. Cấu hình `identity_verification_secret_ref`

`apps/api/src/support/secret-resolver.ts` chỉ cho phép 2 dạng `secret_ref` sau (mọi ref khác bị từ chối fail-closed khi handshake):

1. `env:AIDEV_SECRET_SUPPORT_<NAME>` — biến môi trường trên máy chủ API, chỉ gồm `[A-Z0-9_]` sau tiền tố `AIDEV_SECRET_SUPPORT_`.
2. `file:/run/secrets/support-<name>` — tệp secret gắn qua Docker/container (không chứa `..`).

Nguyên tắc bảo mật:
- Không cache plaintext secret quá phạm vi một request.
- Không log, không ghi audit, không trả plaintext secret qua bất kỳ API nào (API quản trị chỉ hiển thị lại chuỗi `secret_ref`).
- Nếu biến môi trường hoặc tệp secret thiếu/rỗng, handshake trả `401 unauthorized` (fail closed).

---

## 3. Rate limit (giá trị mặc định đề xuất)

Bộ đếm cố định theo cửa sổ lưu trong bảng `rate_limit_hits` (hỗ trợ nhiều replica API; IP thực lấy theo `TRUSTED_PROXY_IPS`).

| Biến môi trường | Mặc định (đề xuất) | Phạm vi hợp lệ | Ý nghĩa |
|---|---|---|---|
| `SUPPORT_RATE_LIMIT_WINDOW_SECONDS` | `60` | `10..3600` | Độ dài cửa sổ tính rate limit (giây) |
| `SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP` | `30` | `1..10000` | Số lần `POST /support/embed/handshake` tối đa / IP / cửa sổ |
| `SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY` | `300` | `1..100000` | Số lần `POST /support/embed/handshake` tối đa / `publishable_key_id` / cửa sổ |
| `SUPPORT_RATE_LIMIT_MESSAGE_PER_IP` | `60` | `1..10000` | Số lần `POST/GET /support/embed/messages` (và `/support/embed/tickets`, scope riêng `support.ticket.ip`) tối đa / IP / cửa sổ |
| `SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV` | `20` | `1..1000` | Số lần `POST /support/embed/messages` (và `POST /support/embed/tickets`, scope riêng `support.ticket.conv`) tối đa / hội thoại / cửa sổ |

Khi vượt ngưỡng, API trả `429 Too Many Requests`, header `Retry-After`, và mã lỗi chung `rate_limited`.

---

## 4. Danh sách đường dẫn API

### 4.1 Phía người vận hành (Session + RBAC, `org_id` lấy từ session)

| Method & Path | Permission | Ghi chú |
|---|---|---|
| `GET /support/products` | `support_product:read` | Liệt kê product CSKH trong org |
| `GET /projects/:slug/support-product` | `support_product:read` | Xem product CSKH của project |
| `POST /projects/:slug/support-product` | `support_product:write` | Tạo product CSKH cho project (1-1) |
| `PATCH /projects/:slug/support-product` | `support_product:write` | Cập nhật `display_name` hoặc `status` (`active`/`disabled`/`archived`) |
| `DELETE /projects/:slug/support-product` | `support_product:write` | Lưu trữ mềm (`status = 'archived'`, không xoá dữ liệu hội thoại) |
| `GET /projects/:slug/support-product/environments` | `support_product:read` | Liệt kê cấu hình `staging`/`production` |
| `GET /projects/:slug/support-product/environments/:env` | `support_product:read` | Chi tiết cấu hình môi trường (chỉ trả `secret_ref`) |
| `POST /projects/:slug/support-product/environments` | `support_product:write` | Tạo môi trường; server tự sinh `publishable_key_id` (`pk_stg_*` / `pk_prd_*`) |
| `PATCH /projects/:slug/support-product/environments/:env` | `support_product:write` | Cập nhật `allowed_origins` hoặc `identity_verification_secret_ref` |
| `DELETE /projects/:slug/support-product/environments/:env` | `support_product:write` | Xoá môi trường chưa phát sinh release/hội thoại (`409` nếu đang dùng) |
| `GET /projects/:slug/support-product/environments/:env/releases` | `support_product:read` | Liệt kê các release đã đăng ký cho môi trường |
| `POST /projects/:slug/support-product/environments/:env/releases` | `support_product:write` | Đăng ký `release_version`, `target_sha`, `release_manifest_digest?`, `deployed_at` |
| `GET /support/products/:id/kb/documents` | `support_product:read` | Liệt kê tài liệu KB của product (mặc định bản mới nhất mỗi `doc_key`, lọc `status`) |
| `POST /support/products/:id/kb/documents` | `support_product:write` | Tạo `draft` revision mới; từ chối `422 kb_content_contains_sensitive_data` nếu `redact()` làm đổi nội dung |
| `POST /support/products/:id/kb/documents/:docId/approve` | `support_product:write` | Duyệt `draft → approved` (ghi `approved_by` từ session + audit) |
| `POST /support/products/:id/kb/documents/:docId/archive` | `support_product:write` | Lưu trữ `approved → archived` (ghi audit) |
| `GET /support/products/:id/kb/search` | `support_product:read` | Xem trước kết quả tra cứu KB cho admin (`q`, `environment`, `release_version`) |
| `GET /support/products/:id/tickets` | `support_ticket:read` | Liệt kê ticket của product (`org_admin`, `maintainer`; lọc `status`, `limit`, `offset`; ghi audit `support_ticket.read`) |
| `GET /support/products/:id/tickets/:ticketId` | `support_ticket:read` | Chi tiết một ticket của product (`org_admin`, `maintainer`; ghi audit `support_ticket.read`) |
| `GET /support/products/:id/tickets/:ticketId/suggestions` | `support_ticket:read` | Bundle gợi ý chỉ đọc cho ticket (`P8-07B`, `org_admin`, `maintainer`; ghép tối đa 500 ticket cùng org+product; kèm `linked_task`; không ghi bảng nghiệp vụ; ghi audit `support_ticket.read`) |
| `POST /support/products/:id/tickets/:ticketId/task` | `support_ticket:read` + `task:write` trên project của ticket (`org_admin`, `maintainer`; D-2026-12-11-01) | Tạo 1 task kỹ thuật từ ticket khi người dùng xác nhận (`confirm: true`); idempotent qua `support_ticket_task_links`; chặn ticket security (`422`); redact nội dung; ghi audit `support_ticket.task_created` (`P8-08B`) |
| `POST /support/products/:id/tickets/:ticketId/answer-suggestion` | `support_ticket:read` + `task:write` (`org_admin`, `maintainer`) | Gợi ý trả lời KB bằng Claude `claude-haiku-5-5` (tắt mặc định khi `SUPPORT_ANSWER_ENABLED=false`; trần chi phí tháng riêng `SUPPORT_ANSWER_MONTHLY_BUDGET_USD` cho toàn bộ org theo `purpose = 'support_answer'`, vượt trả `429 purpose_budget_exceeded`; chỉ gửi `query` đã che PII và tối đa 5 đoạn KB `approved`; không gọi Claude khi không có nguồn; `requiresHuman: true`; ghi audit `support_ticket.answer_suggested` chỉ metadata, `P8-03B` / `SUPPORT-CAP-1`) |

> **RBAC (`REQUIRES_OWNER_APPROVAL`):** `support_product:read` gán cho `org_admin`, `maintainer`, `viewer`; `support_product:write` chỉ gán cho `org_admin`; `project_member` không có quyền trên Product Registry.

> **Giao diện web (P8-UI-02):** các route ghi `POST/PATCH/DELETE /projects/:slug/support-product`, `POST /projects/:slug/support-product/environments`, `PATCH/DELETE /projects/:slug/support-product/environments/:env` và `POST /projects/:slug/support-product/environments/:env/releases` đã có form trên `/support` và `/support/:slug` cho người có `support_product:write` (xem `docs/ux/UX_FLOWS.md` F-08b). Ô `identity_verification_secret_ref` chỉ nhận tham chiếu, không bao giờ điền sẵn giá trị đang lưu.

### 4.2 Phía widget công khai (chỉ mở khi `SUPPORT_GATEWAY_ENABLED=true`)

| Method & Path | Xác thực | Ghi chú |
|---|---|---|
| `GET /support/embed/frame-policy?publishable_key_id=…` | `publishable_key_id` | Công khai; rate limit **theo `publishable_key_id`** (`SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY`/cửa sổ), không theo IP vì route này được `apps/web/proxy.ts` gọi phía server nên IP luôn là IP của web, mọi người dùng sẽ dùng chung một bucket; quá hạn mức thì `/embed` của product đó trả 404 tới hết cửa sổ; chỉ trả `{ allowed_origins }` khi product active, project chưa archive và gateway bật (key sai/tắt/không tồn tại trả `404` giống nhau) |
| `POST /support/embed/handshake` | `publishable_key_id` + `host_origin` (+ `identity_token` tuỳ chọn) | Trả `conversation_token` (32 byte random, TTL 2 giờ, lưu SHA-256 trong DB) |
| `POST /support/embed/messages` | `Authorization: Bearer <conversation_token>` | Redact PII/secret trước khi lưu, tối đa 4000 ký tự, trả phản hồi `system` cố định (chưa bật AI) |
| `GET /support/embed/messages` | `Authorization: Bearer <conversation_token>` | Trả tin nhắn của đúng hội thoại gắn với token đó |
| `POST /support/embed/tickets` | `Authorization: Bearer <conversation_token>` | Tạo ticket (`open`); chặn ẩn danh (`403`), bắt buộc consent nếu có `evidence` (`422`), `redactDeep` trước khi lưu/log |
| `GET /support/embed/tickets` | `Authorization: Bearer <conversation_token>` | Liệt kê ticket của đúng `(product_env, tenant_hash, end_user_ref)`; ẩn danh bị chặn `403` |

---

## 5. Dọn nonce hết hạn & chính sách lưu giữ

- **Dọn nonce (`support_token_nonces`):** Thực hiện khi handshake (sau bước ghi nonce thành công) bằng lệnh xoá giới hạn tối đa `100` dòng hết hạn (`WHERE expires_at < now() LIMIT 100` theo `ctid`), tránh quét/khoá bảng lớn trong luồng request.
- **Lưu giữ hội thoại và ticket:** 90 ngày (D-2026-12-12-04), job xoá ở mục 5.1.
- **Người dùng ẩn danh:** Luôn tạo hội thoại mới, không nhận lịch sử hội thoại cũ và không cho phép gửi bug ticket (chờ Owner quyết định Q3).

### 5.1 Job xoá dữ liệu CSKH (D-3)

Chạy trong service `worker`, **tắt mặc định**. Bật bằng `app.env`:

```env
SUPPORT_RETENTION_ENABLED=true
SUPPORT_RETENTION_DAYS=90                 # 30..3650, mặc định 90
SUPPORT_RETENTION_INTERVAL_SECONDS=3600   # 300..86400, mặc định 3600
```

Mỗi lần chạy (sau khi `worker` khởi động 60 giây, rồi theo chu kỳ), với mốc `cutoff = now - SUPPORT_RETENTION_DAYS`:

| Dữ liệu | Điều kiện xoá | Ghi chú |
|---|---|---|
| `support_tickets` | `status = 'closed'` **và `closed_at < cutoff`** (90 ngày tính từ lúc đóng, D-2026-12-12-12). Ticket `open`, `triaged` được giữ dù cũ bao lâu (D-2026-12-12-11). `closed_at` do trigger DB ghi khi ticket chuyển sang `closed` và xoá khi mở lại; ticket đã đóng trước migration 0045 nhận `closed_at` = thời điểm chạy migration | Liên kết ticket → task xoá trước; quyết định SEV xoá theo (cascade). **Task kỹ thuật không bị xoá** (nội dung đã che PII khi tạo) |
| `support_messages` | `created_at < cutoff` | Hội thoại còn hoạt động chỉ mất các tin nhắn cũ |
| `support_conversations` | `updated_at < cutoff` và không còn tin nhắn hay ticket nào trỏ tới | Hội thoại của ticket đang mở được giữ |

- Xoá theo lô 500 dòng, mỗi lô một transaction; ticket khoá bằng `FOR UPDATE SKIP LOCKED` để không đụng request đang tạo task từ ticket.
- Mỗi org bị xoá dòng có một audit `support.retention_purged`, metadata chỉ có số lượng, `cutoff`, `retentionDays`, `source`; không chép nội dung.
- Log `worker`: `support retention loop started (days=…, interval=…s)` khi khởi động, `support retention run: cutoff=… tickets=… messages=… conversations=…` sau mỗi lần chạy.
- `audit_events` và bản backup DB **không** bị job này xoá. Backup cũ hơn 90 ngày vẫn chứa dữ liệu đã xoá; vòng đời backup theo [BACKUP_RESTORE.md](./BACKUP_RESTORE.md).

**Chạy tay trên VPS** (operator; nên chạy `--dry-run` trước khi bật lần đầu):

```bash
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js support retention run --dry-run
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js support retention run --yes-delete-data
```

Phải có đúng một trong `--dry-run` hoặc `--yes-delete-data`; `--days N` (30..3650) tuỳ chọn. Exit `0` thành công, `2` tham số sai, `1` lỗi khác.

---

## 6. Nhúng UI `/embed`, CSP động và SDK mỏng (P8-02B)

- **Trang nhúng `apps/web/app/embed/page.tsx`:** Render động phía server mỗi request (`force-dynamic`, không cache), bỏ qua `AppShell` quản trị để không truyền session người vận hành vào iframe.
- **Tách header toàn cục (`apps/web/next.config.ts` & `apps/web/proxy.ts`):**
  - Mọi path khác `/embed` và `/embed/*` giữ nguyên `X-Frame-Options: DENY` và `Content-Security-Policy: frame-ancestors 'none'; ...`.
  - Riêng `/embed` và `/embed/*` không gửi `X-Frame-Options`; `apps/web/proxy.ts` gọi `GET /support/embed/frame-policy` qua `apiInternalUrl()` mỗi request và phát sinh nonce ngẫu nhiên:
    - Hợp lệ → HTTP 200, `Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-<random>'; style-src 'self'; frame-ancestors <allowed_origins>; object-src 'none'; base-uri 'none'; form-action 'self'`, `Cache-Control: no-store`.
    - Key sai/không tồn tại hoặc `SUPPORT_GATEWAY_ENABLED` tắt → HTTP 404 với `frame-ancestors 'none'`.
- **Cô lập phiên trong iframe:** `conversation_token` chỉ giữ trong `useRef` bộ nhớ JS (không `localStorage`/`sessionStorage`/cookie), gửi qua `Authorization: Bearer`, giao tiếp `postMessage` kiểm tra chính xác `event.source === window.parent` và `isOriginAllowed(event.origin, allowed_origins)`.
- **SDK mỏng (`packages/support-sdk`):** ESM không dependency, cung cấp `mountSupportWidget()` tạo `<iframe sandbox="allow-scripts allow-same-origin allow-forms" referrerpolicy="no-referrer">`, gửi init và nhận sự kiện `ready`/`error` với `targetOrigin = new URL(baseUrl).origin` (không bao giờ `"*"`). Identity token phải do **backend** của sản phẩm ký.

## 7. Knowledge Base theo product/version (P8-03A)

> Áp dụng cho bảng `support_kb_documents` (migration `0040_support_kb_documents`) và `apps/api/src/support/kb/*`.

### 7.1 Quy trình duyệt tài liệu và tính bất biến

1. **Tạo bản nháp (`draft`):** Người có quyền `support_product:write` gửi `POST /support/products/:id/kb/documents`. Hệ thống chạy `redact()` trên `title` và `body_markdown` — nếu có token/secret/email/SĐT/CCCD làm nội dung thay đổi, trả `422 kb_content_contains_sensitive_data` và không lưu DB. Revision tự tăng theo `(product_id, doc_key)`.
2. **Duyệt (`draft → approved`):** `POST .../documents/:docId/approve` ghi nhận `approved_by` (GitHub user ID số từ session), `approved_at` và ghi `audit_events`. Không cho duyệt lại bản đã duyệt (`409`). Duyệt revision N sẽ tự lưu trữ (`archived`) các revision cũ hơn đang `approved` của cùng `doc_key` trong cùng transaction (audit ghi `supersededDocumentIds`), nên tra cứu không bao giờ trích dẫn nội dung cũ. Duyệt một bản nháp cũ hơn khi đã có revision mới hơn được duyệt bị từ chối `409 kb_document_superseded`. Tài liệu riêng cho từng khoảng phiên bản phải dùng `doc_key` khác nhau.
3. **Bất biến sau khi duyệt:** Trigger DB từ chối mọi `UPDATE` thay đổi `title`, `body_markdown`, `min_release_version`, `max_release_version`, `content_sha256` khi bản ghi đang ở trạng thái `approved` hoặc `archived`, và từ chối `DELETE` bản đã duyệt/lưu trữ. Muốn chỉnh sửa nội dung, tạo `revision` mới ở trạng thái `draft`.
4. **Lưu trữ (`approved → archived`):** `POST .../documents/:docId/archive` chuyển `approved → archived` và ghi `audit_events`. Bản `draft` và `archived` không bao giờ xuất hiện trong kết quả tra cứu.
5. **Phạm vi tra cứu:** Luôn lọc chặt `(org_id, product_id, status = 'approved')`. Khi `release_version` chưa được xác minh (`verified = false` hoặc `null`), chỉ trả về tài liệu không giới hạn phiên bản (`min_release_version IS NULL AND max_release_version IS NULL`). P8-03A chỉ phục vụ tra cứu nội bộ (`KbRetrievalService`) và xem trước cho admin — chưa mở cho `/support/embed/*`.

### 7.2 Giới hạn tra cứu tiếng Việt với cấu hình `simple`

- `search_tsv` dùng `to_tsvector('simple', title || ' ' || body_markdown)` và truy vấn dùng `websearch_to_tsquery('simple', $q)` (không thêm extension Postgres như `unaccent` hay `pgvector`).
- **Không bỏ dấu:** Từ có dấu và không dấu là hai token khác nhau (ví dụ `"đăng nhập"` không khớp `"dang nhap"`).
- **Không tách từ tiếng Việt:** Cấu hình `simple` tách theo khoảng trắng và dấu câu, nên từ ghép tách thành từng tiếng riêng lẻ; tìm cụm chính xác nên dùng dấu ngoặc kép trong `websearch_to_tsquery` hoặc viết tiêu đề/từ khoá rõ nghĩa.
- **Không có embedding:** truy xuất chỉ dùng full-text PostgreSQL. Claude chỉ soạn gợi ý từ kết quả tra cứu, xem §7.3.

### 7.3 Gợi ý trả lời ticket từ KB đã duyệt (P8-03B, tắt mặc định)

- **Cờ cấu hình:** `SUPPORT_ANSWER_ENABLED` (mặc định `false`), `SUPPORT_ANSWER_MAX_TOKENS` (mặc định `1024`, `128..4096`) và `SUPPORT_ANSWER_MONTHLY_BUDGET_USD` (số dương, tối đa `10000`, bắt buộc khi `SUPPORT_ANSWER_ENABLED=true`, theo D-2027-01-01-08 là `10` USD/tháng). Khi tắt, API trả `403 support_answer_disabled` (`flag_disabled`) và giao diện chi tiết ticket không hiển thị khối gợi ý.
- **Trần chi phí tháng riêng theo `purpose` (`SUPPORT-CAP-1`):** Ngoài 3 tầng ngân sách (`instance` → `org` → `provider_account`), `reserveProviderBudget` kiểm tra thêm `purposeCap` trong cùng transaction dưới khoá instance, cộng chi phí tháng (theo `Asia/Ho_Chi_Minh`) của **mọi org** có `provider = 'anthropic'` và `purpose = 'support_answer'`. Vượt trần trả `429 purpose_budget_exceeded`, không tạo dòng `provider_usage`, không gọi Claude và ghi audit `support_ticket.answer_rejected`. Claude Manager và coding dùng `purpose` khác nên không bị trần này chặn.
- **Điều kiện bật:** Đã cấu hình `SUPPORT_ANSWER_MONTHLY_BUDGET_USD`, ngân sách (`org_budgets`) + tài khoản Anthropic của org ở chế độ `usage_mode='api'` đã duyệt (`approved`) + có văn bản/quyết định Owner cho phép bật cờ trên môi trường tương ứng.
- **Phạm vi dữ liệu & kiểm chứng:** Chỉ gửi `query` đã chạy `redact()` và tối đa 5 đoạn trích từ tài liệu `approved` khớp `(org_id, product_id)` và phiên bản đã xác minh của ticket (tối đa 6000 ký tự). Tuyệt đối không gửi mô tả ticket, evidence, hội thoại, `end_user_ref` hay `tenant_hash`. Không cấp tool cho model.
- **Fail-closed:** Không có đoạn KB phù hợp → trả `{ status: "no_source" }` và không gọi Claude / không đặt ngân sách. Trích dẫn phải thuộc tập đoạn đã gửi và được kiểm lại trạng thái `approved` + đúng `revision` trước khi trả về (`409 kb_source_changed` nếu tài liệu bị lưu trữ/thay đổi giữa chừng). Không lưu câu hỏi/câu trả lời vào DB hay log. Widget (`/support/embed/**`) không gọi được tính năng này và hệ thống không tự gửi tin cho khách (`requiresHuman: true`).

---

## 7. Tiếp nhận ticket, consent và che PII (P8-04A)

> Áp dụng cho bảng `support_tickets` (migration `0041_support_tickets`), `packages/contracts/src/support-ticket.ts` và `apps/api/src/support/tickets/*`.

1. **Chặn ẩn danh (fail closed):** Chỉ hội thoại đã xác minh định danh (`anonymous = false`) mới được tạo hoặc xem ticket tại `/support/embed/tickets`. Hội thoại ẩn danh bị từ chối `403 anonymous_ticket_not_allowed` và không ghi bản ghi nào vào DB.
2. **Consent & giới hạn evidence:**
   - Evidence chỉ chấp nhận **văn bản và metadata JSON** (`object` phẳng/lồng tối đa **5** cấp, tối đa **200** khoá, kích thước JSON tối đa **64 KiB** / `65536` bytes). **Không** nhận ảnh chụp, file nhị phân, video, HAR hay session replay (thuộc P8-04B nếu Owner duyệt).
   - Khi gửi kèm `evidence`, bắt buộc có `evidence_consent: true` (nếu thiếu hoặc `false` → trả `422 evidence_consent_required`, không lưu gì). DB ràng buộc thêm `CHECK (evidence IS NULL OR evidence_consent = true)` và ghi `consent_at` phía server. Khi không gửi `evidence`, cột `evidence` lưu `NULL`.
3. **Giới hạn kích thước & che PII (`redactDeep`):**
   - `title` ≤ `200` ký tự, `description` ≤ `8000` ký tự; schema `.strict()` từ chối mọi trường ngữ cảnh giả mạo (`org_id`, `project_id`, `tenant_hash`, `end_user_ref`).
   - `title`, `description` và `evidence` đi qua `redactDeep()` trước khi lưu DB và trước khi ghi log; DTO trả về cho end user không chứa `tenant_hash`, `end_user_ref`, `org_id`, `project_id`.
   - 5 thuộc tính ngữ cảnh lấy hoàn toàn từ hội thoại phía server; `release_version` đi qua `resolveReleaseVersion`.
4. **Quyền xem phía quản trị & audit:** `GET /support/products/:id/tickets*` yêu cầu `support_ticket:read` (`org_admin`, `maintainer`; Owner D-2026-12-11-02) và luôn ghi audit `support_ticket.read` (chỉ metadata, không chép nội dung ticket vào audit).
5. **Retention:** ticket đã đóng, 90 ngày tính từ `closed_at` (D-2026-12-12-04, D-2026-12-12-11, D-2026-12-12-12); ticket đang mở được giữ. Job xoá ở mục 5.1.
