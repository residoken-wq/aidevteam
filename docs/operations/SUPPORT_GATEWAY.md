# Vận hành Support Gateway (P8-02A)

> Áp dụng cho phần backend của Support Widget & Product Registry (`apps/api/src/support/*`, migration `0039_support_registry`).
> Đặc tả giao thức xem tại [SUPPORT_SDK_SPEC.md](../architecture/SUPPORT_SDK_SPEC.md) và [ADR-006](../architecture/ADR-006-support-widget-identity.md).

---

## 1. Bật / tắt Support Gateway

Toàn bộ route công khai `/support/embed/**` **tắt mặc định**. Khi `SUPPORT_GATEWAY_ENABLED` khác `"true"`, mọi request tới `/support/embed/**` trả về `404 Not Found` trước khi chạm rate limit hay DB.

```env
SUPPORT_GATEWAY_ENABLED=true
```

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
| `SUPPORT_RATE_LIMIT_MESSAGE_PER_IP` | `60` | `1..10000` | Số lần `POST/GET /support/embed/messages` tối đa / IP / cửa sổ |
| `SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV` | `20` | `1..1000` | Số lần `POST /support/embed/messages` tối đa / hội thoại / cửa sổ |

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

> **RBAC (`REQUIRES_OWNER_APPROVAL`):** `support_product:read` gán cho `org_admin`, `maintainer`, `viewer`; `support_product:write` chỉ gán cho `org_admin`; `project_member` không có quyền trên Product Registry.

### 4.2 Phía widget công khai (chỉ mở khi `SUPPORT_GATEWAY_ENABLED=true`)

| Method & Path | Xác thực | Ghi chú |
|---|---|---|
| `GET /support/embed/frame-policy?publishable_key_id=…` | `publishable_key_id` | Công khai; rate limit **theo `publishable_key_id`** (`SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY`/cửa sổ), không theo IP vì route này được `apps/web/proxy.ts` gọi phía server nên IP luôn là IP của web, mọi người dùng sẽ dùng chung một bucket; quá hạn mức thì `/embed` của product đó trả 404 tới hết cửa sổ; chỉ trả `{ allowed_origins }` khi product active, project chưa archive và gateway bật (key sai/tắt/không tồn tại trả `404` giống nhau) |
| `POST /support/embed/handshake` | `publishable_key_id` + `host_origin` (+ `identity_token` tuỳ chọn) | Trả `conversation_token` (32 byte random, TTL 2 giờ, lưu SHA-256 trong DB) |
| `POST /support/embed/messages` | `Authorization: Bearer <conversation_token>` | Redact PII/secret trước khi lưu, tối đa 4000 ký tự, trả phản hồi `system` cố định (chưa bật AI) |
| `GET /support/embed/messages` | `Authorization: Bearer <conversation_token>` | Trả tin nhắn của đúng hội thoại gắn với token đó |

---

## 5. Dọn nonce hết hạn & chính sách lưu giữ

- **Dọn nonce (`support_token_nonces`):** Thực hiện khi handshake (sau bước ghi nonce thành công) bằng lệnh xoá giới hạn tối đa `100` dòng hết hạn (`WHERE expires_at < now() LIMIT 100` theo `ctid`), tránh quét/khoá bảng lớn trong luồng request.
- **Lưu giữ hội thoại (`support_conversations`, `support_messages`):** Hiện ở trạng thái **`CHƯA CẤU HÌNH`** (chờ Owner quyết định Q2 trong `SUPPORT_SDK_SPEC.md §8`). Không tự xoá dữ liệu hội thoại.
- **Người dùng ẩn danh:** Luôn tạo hội thoại mới, không nhận lịch sử hội thoại cũ và không cho phép gửi bug ticket (chờ Owner quyết định Q3).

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
