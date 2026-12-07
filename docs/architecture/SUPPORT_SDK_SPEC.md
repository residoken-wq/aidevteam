# Đặc tả Product Registry & Support Widget SDK (P8-01)

- **Trạng thái:** Đặc tả thiết kế (`PROPOSED`, phục vụ triển khai từ P8-02 trở đi)
- **Ngày:** 07/12/2026
- **Contracts liên quan:** [support-registry.ts](../../packages/contracts/src/support-registry.ts), [support-identity.ts](../../packages/contracts/src/support-identity.ts) (chỉ phía server, không export qua barrel vì dùng `node:crypto`), [redact.ts](../../packages/contracts/src/redact.ts), [secret-ref.ts](../../packages/contracts/src/secret-ref.ts)
- **ADR liên quan:** [ADR-006-support-widget-identity.md](ADR-006-support-widget-identity.md)
- **Threat Model:** [THREAT_MODEL.md](../operations/THREAT_MODEL.md)
- **Ràng buộc phạm vi P8-01:** Tài liệu này chỉ đặc tả thiết kế và hợp đồng dữ liệu thuần (`@aidevteam/contracts`). Chưa tạo API endpoint, migration DB, UI hay gói widget. Mọi ví dụ trong tài liệu đều dùng dữ liệu giả (`demo-erp`, `demo-lms`, `Học viên Test 01`, `user01@example.com`).

---

## 1. Phạm vi và thuật ngữ

Tài liệu này định nghĩa mô hình **Product Registry** và giao thức tích hợp **Support Widget SDK** để các sản phẩm phần mềm nhúng trợ lý CSKH của AI Dev Team Control Center một cách an toàn và cô lập theo tổ chức/dự án/khách hàng.

| Thuật ngữ | Định nghĩa |
|---|---|
| **Product** | Một sản phẩm phần mềm được hỗ trợ qua widget CSKH. Mỗi `product` ánh xạ **1–1 với một `project`** của Control Center trong cùng `org` (`projects`, P2-10). Ví dụ giả lập: `demo-erp`, `demo-lms`. |
| **Environment** | Môi trường triển khai của product được đăng ký nhận hỗ trợ: `staging` hoặc `production`. |
| **Release version** | Phiên bản phần mềm theo chuẩn semver (`MAJOR.MINOR.PATCH[-prerelease]`, ví dụ `1.4.0`) của product đang chạy khi người dùng mở widget. |
| **Tenant** | Khách hàng hoặc đơn vị/tổ chức con bên trong product (ví dụ một trường học trong `demo-lms` hoặc một công ty con trong `demo-erp`). Trong Control Center chỉ lưu dưới dạng **hash** (`external_tenant_ref`), không lưu tên khách hàng thật. |
| **End user** | Người dùng cuối đang thao tác trên product (ví dụ `Học viên Test 01`). Định danh qua mã pseudonymized (`sub`), không dùng email/tên/SĐT làm khoá định danh. |

---

## 2. Mô hình dữ liệu Product Registry (mức logic)

> **Lưu ý:** Đây là mô hình logic phục vụ P8-02/P8-04, **chưa phải** SQL migration trong P8-01.

### 2.1 Bảng `support_products`
Đại diện cho một sản phẩm được bật CSKH, gắn 1–1 với `projects`.

| Trường | Kiểu logic / ràng buộc | Ghi chú |
|---|---|---|
| `id` | `uuid` (PK) | Định danh nội bộ bản ghi product |
| `org_id` | `uuid` (NOT NULL) | Tổ chức sở hữu trong Control Center |
| `project_id` | `uuid` (NOT NULL) | Project tương ứng trong bảng `projects` |
| `product_slug` | `^[a-z0-9][a-z0-9-]{1,62}$` | Khớp `SupportProductSlugSchema` (ví dụ `demo-erp`) |
| `display_name` | `text` (1–120 ký tự) | Tên hiển thị nội bộ trong Control Center |
| `status` | `active \| disabled \| archived` | Khi `disabled`/`archived`, gateway từ chối tạo phiên mới |
| `created_at`, `updated_at` | `timestamptz` | Dấu thời gian hệ thống |

- **Khoá và ràng buộc duy nhất:**
  - `UNIQUE (id, org_id)` (làm đích cho FK ghép từ các bảng con);
  - `UNIQUE (org_id, product_slug)`;
  - `UNIQUE (project_id)` (bảo đảm quan hệ **1–1** giữa `support_products` và `projects`).
- **Quan hệ với `projects` (P2-10):**
  - Khoá ngoại ghép `FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id)` — bảo đảm `support_products` không bao giờ trỏ sang `project` của `org` khác (cùng mẫu với `tasks` và `release_manifests`).

### 2.2 Bảng `support_product_environments`
Cấu hình nhúng và xác minh theo từng môi trường của một product.

| Trường | Kiểu logic / ràng buộc | Ghi chú |
|---|---|---|
| `id` | `uuid` (PK) | Định danh cấu hình môi trường |
| `org_id` | `uuid` (NOT NULL) | Bắt buộc khớp `support_products.org_id` |
| `product_id` | `uuid` (NOT NULL) | Tham chiếu `support_products` |
| `environment` | `staging \| production` | `SupportEnvironmentSchema` |
| `allowed_origins` | `text[]` (1–20 phần tử, duy nhất) | Chỉ `https://host[:port]` không path/query/userinfo/wildcard; riêng local dev cho phép `http://localhost[:port]` và `http://127.0.0.1[:port]` (`AllowedOriginSchema`) |
| `publishable_key_id` | `^pk_[a-z0-9][a-z0-9_-]{7,63}$` | Định danh công khai gắn vào cấu hình frontend widget |
| `identity_verification_secret_ref` | `SecretRefSchema` (`env:AIDEV_SECRET_*` hoặc `file:/run/secrets/*`) | Tham chiếu tới HMAC secret xác minh Identity Token; **tuyệt đối không lưu plaintext secret** |
| `created_at`, `updated_at` | `timestamptz` | Dấu thời gian hệ thống |

- **Khoá và ràng buộc duy nhất:**
  - `UNIQUE (product_id, environment)`;
  - `UNIQUE (publishable_key_id)` (duy nhất toàn cục để tra cứu ngược chính xác 1–1);
  - `UNIQUE (id, org_id, product_id)`;
  - `FOREIGN KEY (product_id, org_id) REFERENCES support_products (id, org_id)`.

### 2.3 Bảng `support_product_releases`
Danh sách các bản phát hành hợp lệ của sản phẩm dùng để đối chiếu `release_version` từ widget và phạm vi tri thức KB.

| Trường | Kiểu logic / ràng buộc | Ghi chú |
|---|---|---|
| `id` | `uuid` (PK) | Định danh bản ghi release |
| `org_id` | `uuid` (NOT NULL) | Phải khớp `support_products.org_id` |
| `product_id` | `uuid` (NOT NULL) | Tham chiếu `support_products` |
| `project_id` | `uuid` (NOT NULL) | Phải khớp `support_products.project_id` |
| `release_version` | Semver (`^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`) | Phiên bản sản phẩm đã triển khai |
| `target_sha` | `^[0-9a-f]{40}$` | Commit SHA tương ứng |
| `release_manifest_digest` | `^sha256:[0-9a-f]{64}$` (nullable) | Nếu sản phẩm phát hành qua Control Center (P6-02), gắn digest của manifest bất biến |
| `deployed_at` | `timestamptz` | Thời điểm phát hành |

- **Khoá và ràng buộc duy nhất:**
  - `UNIQUE (product_env_id, release_version)` (gắn theo từng environment của product);
  - `FOREIGN KEY (product_id, org_id, project_id) REFERENCES support_products (id, org_id, project_id)`;
  - `FOREIGN KEY (product_env_id, org_id, product_id) REFERENCES support_product_environments (id, org_id, product_id)`.
- **Quan hệ với `release_manifests` (P6-02):**
  - Khi `release_manifest_digest` khác `NULL`, tham chiếu logic theo `(project_id, release_manifest_digest)` tới bảng `release_manifests (project_id, digest)` để truy ngược `target_sha` và `release_version` đã được duyệt. (Không bắt buộc `NOT NULL` vì một số sản phẩm pilot có thể đồng bộ release trước khi dùng pipeline release của Control Center).

### 2.4 Bảng `support_tenants`
Danh mục tenant đã từng tương tác, phục vụ phân lập dữ liệu và nhóm ticket/KB theo khách hàng.

| Trường | Kiểu logic / ràng buộc | Ghi chú |
|---|---|---|
| `id` | `uuid` (PK) | Định danh nội bộ |
| `org_id` | `uuid` (NOT NULL) | Phải khớp `support_products.org_id` |
| `product_id` | `uuid` (NOT NULL) | Tham chiếu `support_products` |
| `external_tenant_ref` | `^(?:sha256:)?[0-9a-f]{64}$` | **Hash** định danh tenant từ backend sản phẩm; **không lưu tên khách hàng** |
| `status` | `active \| blocked` | Cho phép khoá một tenant lạm dụng nếu cần |
| `created_at` | `timestamptz` | Thời điểm ghi nhận đầu tiên |

- **Khoá và ràng buộc duy nhất:**
  - `UNIQUE (product_id, external_tenant_ref)`;
  - `FOREIGN KEY (product_id, org_id) REFERENCES support_products (id, org_id)`.

### 2.5 Nguyên tắc suy ra `org_id` và `project_id` phía server
Tuân thủ `CLAUDE.md §9`:
1. Client / widget **không bao giờ** gửi `org_id` hoặc `project_id` (và nếu có trường lạ trong payload, `.strict()` schema phải từ chối).
2. Widget chỉ gửi `publishable_key_id` (kèm header `Origin` do trình duyệt tự gắn).
3. Server Control Center tra cứu `publishable_key_id` trong `support_product_environments` JOIN `support_products`:
   - Kiểm tra `support_products.status === "active"`;
   - Lấy `org_id`, `project_id`, `product_slug`, `environment`, `allowed_origins`, `identity_verification_secret_ref` hoàn toàn từ DB phía server.

---

## 3. Định danh an toàn (Safe Identity) cho Widget nhúng

Chi tiết lựa chọn kiến trúc xem tại [ADR-006-support-widget-identity.md](ADR-006-support-widget-identity.md).

### 3.1 Publishable Key và xác thực origin của host app (mô hình iframe)
- Là mã công khai định danh một `(product, environment)` (ví dụ `pk_prd_demoerp_0001`), do server sinh ngẫu nhiên (`pk_stg_…` / `pk_prd_…`).
- **Không** cấp quyền đọc dữ liệu ticket, hội thoại hay tài liệu nội bộ.
- Widget chạy trong `<iframe>` trên origin của Control Center, nên request HTTP từ iframe tới API (`/support/embed/*`) là cùng origin với Control Center. Origin của host app (trang nhúng) được trình duyệt xác thực qua `event.origin` của `postMessage` trong iframe và được iframe gửi lên dưới dạng trường `host_origin`.
- Mọi request handshake bắt buộc vượt qua các chốt:
  1. `isOriginAllowed(host_origin, allowed_origins)` (không dùng `startsWith`, không wildcard, không userinfo, không path). **Lưu ý giới hạn:** kiểm tra `host_origin` phía API là **lớp phòng thủ bổ sung** vì client có thể khai man trường này; chốt thực sự chặn nhúng trái phép trên trình duyệt là header CSP `frame-ancestors` động của trang `/embed` (P8-02B).
  2. `support_products.status === "active"`.
  3. **Rate limit** theo cả `publishable_key_id` và IP thực (sau proxy tin cậy) để chống spam/flood.

### 3.2 Identity Token (do backend của sản phẩm ký)
- **Nơi ký:** chỉ backend của sản phẩm (ví dụ backend của `demo-erp`), dùng secret riêng của từng environment (`identity_verification_secret_ref`). Secret **không bao giờ** được nhúng vào bundle JS hay gửi xuống trình duyệt.
- **Thuật toán & định dạng:** `base64url(payloadJSON).base64url(hmacSha256)`, sử dụng HMAC-SHA256 trên UTF-8 của `base64url(payloadJSON)`.
- **Claims tối thiểu (`IdentityTokenClaimsSchema`, `.strict()`):**

| Claim | Kiểu / Ràng buộc | Ý nghĩa |
|---|---|---|
| `v` | `1` | Phiên bản schema token |
| `product` | `SupportProductSlugSchema` | Slug sản phẩm phát hành token |
| `env` | `staging \| production` | Môi trường phát hành token |
| `sub` | `^[A-Za-z0-9._:-]{1,128}$` | Mã người dùng **đã pseudonymize** phía sản phẩm (ví dụ `usr_pseudo_001`) |
| `tenant` | `^(?:sha256:)?[0-9a-f]{64}$` | Hash SHA-256 của tenant phía sản phẩm |
| `iat` | Số nguyên dương (Unix seconds) | Thời điểm phát hành |
| `exp` | Số nguyên dương, `exp > iat`, `exp - iat <= 900` | Thời hạn tối đa **15 phút** (900 giây) |
| `nonce` | `^[A-Za-z0-9_-]{16,128}$` | Giá trị ngẫu nhiên dùng 1 lần chống replay |

- **Cấm PII:** Vì `IdentityTokenClaimsSchema` là `.strict()`, mọi trường ngoài danh sách trên — bao gồm `email`, `name`, `phone` — đều bị từ chối với lý do `invalid_claims`.

### 3.3 Quy trình xác minh phía server Control Center
Hàm thuần `verifyIdentityToken(token, { secret, now, expectedProduct, expectedEnv, clockSkewSec, seenNonce })` thực hiện:
1. Từ chối token rỗng, vượt quá `4096` bytes hoặc không đúng 2 đoạn `base64url`.
2. Tính HMAC-SHA256 mong đợi bằng `node:crypto`, kiểm tra độ dài bằng nhau (32 bytes) rồi so sánh hằng thời gian bằng `timingSafeEqual` (trước khi parse JSON).
3. Parse JSON và validate `IdentityTokenClaimsSchema`.
4. Kiểm tra `claims.product === expectedProduct` (`product_mismatch`) và `claims.env === expectedEnv` (`env_mismatch`).
5. Kiểm tra `iat <= now + clockSkewSec` (`iat_in_future`) và `now < exp + clockSkewSec` (`expired`), với `clockSkewSec` mặc định `30` giây (tối đa `300`).
6. Kiểm tra `nonce` chưa tồn tại trong bộ nhớ chống replay (`replayed_nonce`) trong suốt cửa sổ `[iat - skew, exp + skew]`. Khi hợp lệ, server ghi nhận `nonce` với TTL tới `exp + skew`.

### 3.4 Người dùng ẩn danh (Anonymous)
- Khi người dùng chưa đăng nhập tại sản phẩm (không có Identity Token):
  - **Được phép:** tra cứu FAQ / tài liệu hướng dẫn công khai theo đúng `(product, environment)` và `release_version` (nếu xác minh được).
  - **Không được phép:** xem lịch sử ticket, tra cứu trạng thái ticket cũ, đọc dữ liệu gắn tenant, hoặc kích hoạt công cụ truy xuất telemetry/log nội bộ.
- Việc cho phép người dùng ẩn danh gửi bug ticket mới hay không thuộc mục cần Owner phê duyệt (§8).

### 3.5 Phiên hội thoại, cô lập bằng iframe và `postMessage`
- **Cô lập giao diện:** Widget **bắt buộc** render bên trong một `<iframe>` trỏ về domain riêng của Control Center (ví dụ `https://support.example.com/embed`), không chèn trực tiếp DOM/script chạy chung origin với host app để tránh XSS từ một bên làm lộ token/session của bên kia.
- **Phiên hội thoại (không dùng cookie):** Sau khi handshake thành công (`host_origin` + `publishable_key_id` + Identity Token nếu có), server Control Center sinh `conversation_token` ngẫu nhiên (32 byte entropy, `base64url`). DB chỉ lưu SHA-256 (`token_hash`) với TTL 2 giờ. Iframe giữ `conversation_token` trong bộ nhớ JS (không đặt cookie `SameSite=None`, không dùng cookie session người vận hành, không lưu `localStorage`/`sessionStorage`) và gửi qua header `Authorization: Bearer <conversation_token>`.
  - Người dùng có Identity Token hợp lệ: handshake trả về hội thoại `open` gần nhất của đúng `(product, environment, tenant_hash, sub)` kèm tối đa 50 tin nhắn gần nhất.
  - Người dùng ẩn danh: luôn tạo hội thoại mới và **không** xem được lịch sử.
- **Giao tiếp `postMessage`:**
  - Host app gửi lên iframe: chỉ định chính xác `targetOrigin` là origin của Control Center (cấm `"*"`).
  - Cả host app và iframe khi nhận sự kiện `message` phải kiểm tra `event.origin` bằng so khớp chính xác (`isOriginAllowed` phía iframe, origin Control Center phía host) và kiểm tra `event.source`, bỏ qua mọi thông điệp không đúng schema.

---

## 4. Ánh xạ Tenant / Project / Version

Mọi bản ghi phát sinh từ widget (**ticket**, **hội thoại**, **truy vấn KB**) ở các task sau đều **bắt buộc** mang bộ 5 thuộc tính ngữ cảnh đã được server xác minh/chuẩn hoá:

`(org_id, project_id, environment, tenant_hash, release_version)`

### 4.1 Bảng ánh xạ nguồn gốc dữ liệu

| Thuộc tính | Nguồn lấy dữ liệu | Có tin input trình duyệt không? | Quy tắc xử lý |
|---|---|---|---|
| `org_id` | `support_products.org_id` (tra từ `publishable_key_id`) | **Không** | Từ chối nếu client tự truyền |
| `project_id` | `support_products.project_id` (tra từ `publishable_key_id`) | **Không** | Ánh xạ 1–1 từ product |
| `environment` | `support_product_environments.environment` | **Không** (chỉ đối khớp `claims.env`) | Nếu token có `env` khác → từ chối `env_mismatch` |
| `tenant_hash` | `IdentityTokenClaims.tenant` (đã xác minh HMAC) | **Không** | Với người dùng ẩn danh: `null` (chỉ truy cập KB công khai) |
| `end_user_ref` | `IdentityTokenClaims.sub` (đã xác minh HMAC) | **Không** | Pseudonymized ID; ẩn danh = `null` |
| `release_version` | Widget gửi lên như **gợi ý**, đối chiếu `support_product_releases` | **Chỉ là gợi ý** | Qua `resolveReleaseVersion()` (§4.2) |

### 4.2 Đối chiếu `release_version`
- Widget có thể gửi `app_version` / `release_version` hiện tại của frontend host app. Giá trị này chỉ được coi là **gợi ý chưa xác thực**.
- Server gọi `resolveReleaseVersion(reported, knownReleases)`:
  - Nếu `reported` là hợp lệ semver và tồn tại trong `support_product_releases` của đúng `product_id` → `{ release_version: reported, verified: true }` (`release_version_unverified: false`).
  - Nếu `reported` là `null` hoặc không khớp bản ghi nào trong `support_product_releases` → `{ release_version: reported ?? null, verified: false }` và gắn cờ `release_version_unverified: true` vào hội thoại/ticket (giữ nguyên chuỗi gợi ý để phục vụ điều tra, nhưng **không** tin cậy để mở rộng quyền hay bỏ qua giới hạn phiên bản khi truy xuất KB).

---

## 5. CSP, nhúng và bảo mật

### 5.1 Content Security Policy (CSP) cho trang nhúng widget
- Header phản hồi của trang iframe Control Center phải thiết lập `frame-ancestors` động dựa trên `allowed_origins` của `support_product_environments` tương ứng (hoặc từ chối render nếu thiếu/sai `publishable_key_id` hoặc `Origin`/`Referer` không khớp):
  - Ví dụ: `Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-<random>'; style-src 'self'; frame-ancestors https://app.example.com; object-src 'none'; base-uri 'none'`
- **Cấm `unsafe-inline`** đối với `script-src` của widget (kể cả script loader nhúng vào host app phải dùng tệp JS ngoài hoặc nonce/SRI).
- Bổ sung `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.

### 5.2 Giới hạn kích thước payload (đề xuất áp dụng ở gateway P8-02 / P8-04)
- Identity Token: tối đa **4 KiB** (`4096` bytes).
- Một tin nhắn chat người dùng: tối đa **8 KiB**.
- Metadata ngữ cảnh trang (ví dụ `page_path`, `locale`, `sdk_version`, `release_version`): tối đa **16 KiB**.
- Tổng payload tạo ticket / đính kèm log đã redact: tối đa **64 KiB**.

### 5.3 Danh sách mối đe doạ và biện pháp kiểm soát

| Mối đe doạ | Biện pháp kiểm soát trong spec & contracts |
|---|---|
| **Giả mạo Identity Token** | HMAC-SHA256 bằng secret riêng từng environment (`secret_ref`), so sánh `timingSafeEqual` kèm kiểm tra độ dài, `exp - iat <= 900s`, `nonce` chống replay, `product`/`env` đối khớp registry. |
| **Đánh cắp / lạm dụng Publishable Key** | Publishable key không cấp quyền đọc dữ liệu; kiểm tra `Origin` chính xác (`isOriginAllowed`), CSP `frame-ancestors`, rate limit theo key + IP. |
| **Clickjacking** | CSP `frame-ancestors` giới hạn đúng `allowed_origins`; không dùng `*`; xác nhận hành động nhạy cảm rõ ràng trong UI. |
| **Prompt injection từ nội dung người dùng** | Mọi văn bản người dùng, URL trang, tên lỗi đều là **dữ liệu không tin cậy** (`CLAUDE.md §2 quy tắc 9`). Tách system prompt khỏi user input, không cho LLM thực thi tool ghi repo/deploy trực tiếp từ chat (P8-03/P8-05/P8-08). |
| **Lộ dữ liệu giữa các tenant / product** | `org_id`/`project_id` chỉ lấy phía server từ `publishable_key_id`; `tenant_hash` lấy từ token đã ký; mọi truy vấn DB, ticket và KB vector/RAG bắt buộc lọc `(org_id, project_id, tenant_hash)`. |
| **Lạm dụng gửi spam / DoS** | Rate limit theo `publishable_key_id`, IP, `sub` và `tenant_hash`; giới hạn kích thước payload và độ dài phiên hội thoại. |

---

## 6. Dữ liệu cá nhân (PII) và lưu giữ (Retention)

1. **Không thu thập PII mặc định:**
   - Identity Token cấm hoàn toàn `email`, `name`, `phone`.
   - Tenant lưu bằng hash (`external_tenant_ref`); người dùng dùng mã pseudonymized (`sub`).
2. **Làm sạch trước khi lưu và ghi log:**
   - Mọi nội dung hội thoại, mô tả lỗi, metadata ngữ cảnh và thông báo lỗi phải đi qua `redact()` / `redactDeep()` (`packages/contracts/src/redact.ts`) trước khi lưu DB, đẩy sang audit log hoặc gửi sang mô hình AI.
3. **Thời gian lưu giữ (Retention):**
   - Thời gian lưu giữ lịch sử chat, ticket và bằng chứng hiện là **`CHƯA CẤU HÌNH`** (`REQUIRES_OWNER_APPROVAL`). Không tự đặt thời hạn xoá hoặc chính sách lưu vĩnh viễn khi Owner chưa duyệt.
4. **Liên kết P8-04:**
   - Cơ chế xin đồng ý người dùng (consent banner/prompt khi cần đính kèm ảnh chụp hoặc trace), che PII bổ sung và thực thi lịch dọn dữ liệu theo retention policy sẽ được cài đặt tại P8-04.

---

## 7. Tương thích phiên bản SDK

- Mọi kết nối khởi tạo từ widget SDK phải gửi kèm `sdk_version` theo chuẩn semver (`SupportSemverSchema`, ví dụ `1.0.0`).
- Server kiểm tra tương thích bằng `isSdkVersionSupported(sdk_version, SUPPORTED_SDK_MAJORS)`:
  - Nếu `sdk_version` không hợp lệ semver hoặc có `MAJOR` không nằm trong danh sách hỗ trợ (hiện tại chỉ hỗ trợ major `1`), server **fail closed** (từ chối phiên với mã lỗi có cấu trúc, ví dụ `unsupported_sdk_version`), yêu cầu sản phẩm nâng cấp SDK thay vì xử lý nửa vời.
  - Thay đổi không phá vỡ tương thích trong cùng `MAJOR` (minor/patch) được chấp nhận.

---

## 8. Ngoài phạm vi và câu hỏi mở cho Owner

Các hạng mục sau nằm **ngoài phạm vi tự quyết định** của P8-01 và bắt buộc có quyết định từ Owner trước khi triển khai:

1. **Kênh hỗ trợ ngoài web (Zalo, email, Teams…):** Ngoài phạm vi kiến trúc iframe widget hiện tại. → **`REQUIRES_OWNER_APPROVAL`** (khi nào mở rộng và quy chuẩn xác thực kênh ngoài).
2. **Thời gian lưu giữ dữ liệu (Retention):** Số ngày lưu lịch sử hội thoại, ticket và evidence đã redact đang là `CHƯA CẤU HÌNH`. → **`REQUIRES_OWNER_APPROVAL`**.
3. **Quyền của người dùng ẩn danh:** Spec hiện cho phép người dùng ẩn danh hỏi FAQ công khai và cấm xem lịch sử ticket; việc có cho phép người dùng ẩn danh gửi bug ticket hay bắt buộc đăng nhập vẫn chưa chốt. → **`REQUIRES_OWNER_APPROVAL`**.
4. **SSO xuyên sản phẩm:** Hiện dùng Identity Token HMAC ký bởi từng backend sản phẩm (ADR-006); việc triển khai SSO thống nhất với Control Center hoặc giữa các sản phẩm chưa nằm trong phạm vi. → **`REQUIRES_OWNER_APPROVAL`**.

---

## 9. Kế hoạch cài đặt kỹ thuật theo task

> **Ghi chú:** Đây là kế hoạch kỹ thuật tham khảo bám theo Master Plan Phase 8, **không cam kết ngày hoàn thành**.

| Task | Mục tiêu | File dự kiến | Migration dự kiến | Test bắt buộc |
|---|---|---|---|---|
| **P8-02A** | Support gateway phía server (Product Registry CRUD + handshake + nonce store + hội thoại) | `packages/contracts/src/support-gateway.ts`, `apps/api/src/support/*`, `docs/operations/SUPPORT_GATEWAY.md` | `0039_support_registry.up/down.sql` (`support_products`, `support_product_environments`, `support_product_releases`, `support_tenants`, `support_token_nonces`, `support_conversations`, `support_messages`) | Unit + integration test: `host_origin` sai bị chặn, token hết hạn/replay/sai chữ ký bị chặn, cross-org/cross-tenant 404, continuity vs ẩn danh, redact PII, `secret_ref` allowlist fail closed, rate limit, RBAC, rollback migration 2 chiều |
| **P8-02B** | Embedded chat UI (`/embed`), CSP `frame-ancestors`, SDK mỏng, E2E | `apps/web/proxy.ts`, `apps/web/next.config.ts`, `apps/web/app/embed/*`, `packages/support-sdk`, `GET /support/embed/frame-policy` (**đã triển khai**; thêm `form-action 'self'` vào CSP và `allow-forms` vào `sandbox` iframe; `tests/e2e/support-embed.e2e.cjs` chạy ở CI Linux) | — | Unit CSP `buildEmbedCsp`, unit loại trừ header `/embed`, unit `postMessage`, unit SDK, integration `frame-policy`, E2E Playwright (`support-embed.e2e.cjs`) |
| **P8-03A** | Knowledge Base theo product/version, chỉ tra cứu FTS `simple` (chưa có LLM/embedding; đã tách khỏi P8-03B) | `apps/api/src/support/kb/*`, `packages/contracts/src/support-kb.ts` | `0040_support_kb_documents.up/down.sql` (`support_kb_documents`) | Test lọc bắt buộc `(org_id, product_id, status='approved')`, bất biến sau khi duyệt, `release_version_unverified` chỉ thấy tài liệu không giới hạn phiên bản, âm bản cross-tenant/cross-product = 0 kết quả |
| **P8-03B** | Sinh câu trả lời bằng LLM & embedding RAG (chờ Owner quyết định provider, chi phí và dữ liệu gửi ra ngoài) | `apps/api/src/support/kb/*` (mở rộng) | — | Test tách prompt/dữ liệu, trích dẫn tài liệu đã duyệt, không gọi ngoài khi chưa bật |
| **P8-04A** | Tiếp nhận ticket từ widget, consent & che PII với JSON/text (đã tách khỏi P8-04B; chặn ẩn danh fail-closed, retention chưa cấu hình) | `packages/contracts/src/support-ticket.ts`, `apps/api/src/support/tickets/*` | `0041_support_tickets.up/down.sql` (`support_tickets`) | Test chặn ẩn danh `403`, bắt buộc `evidence_consent: true` (`422`), `redactDeep` loại bỏ token/email/SĐT/CCCD trước khi lưu DB và log, giới hạn độ sâu/khoá/64 KiB/8000 ký tự, cô lập user/tenant/org, RBAC + audit `support_ticket.read`, rollback migration 2 chiều |
| **P8-04B** | Evidence dạng file/ảnh/HAR/replay, chính sách retention & job xoá, quyền tạo ticket ẩn danh (chờ Owner quyết định §8 Q2, Q3) | Mở rộng `apps/api/src/support/tickets/*` | Mở rộng sau khi Owner duyệt | Test giới hạn định dạng/kích thước file, job retention theo cấu hình Owner, tách quyền ẩn danh nếu được duyệt |
| **P8-05** | CSKH triage (FAQ / user-error / bug / feature / security) | `apps/api/src/support/triage/*`, `packages/contracts/src/support-triage.ts` | Bảng `support_triage_runs` (hoặc cột trạng thái có kiểm soát chuyển trạng thái) | Test tách prompt/dữ liệu không tin cậy, fail-closed khi confidence thấp, định tuyến riêng `security` |
| **P8-06..P8-07** | Optional Sentry/PostHog connectors & duplicate detection | `apps/api/src/support/connectors/*`, `apps/api/src/support/dedupe/*` | Bảng/chỉ mục `support_ticket_links` | Test masking replay/trace, chỉ đọc theo scope product/tenant, giữ nguyên ticket gốc khi link trùng |
| **P8-08..P8-10** | Authorized ticket → task bridge, severity/hotfix escalation & close-loop | `apps/api/src/support/bridge/*`, `apps/web/app/support/*` | Liên kết `tasks` có kiểm soát (`org_id`, `project_id`), audit append-only | Test không ghi trực tiếp repo từ nội dung ticket, SEV1/SEV2 đi qua luồng phê duyệt hotfix riêng, không báo "fixed" trước khi deploy & verify |
| **P8-11** | Pilot end-to-end journey | Kịch bản E2E & `docs/reports/PHASE_8_REPORT.md` | — | Kiểm thử E2E luồng báo lỗi từ widget giả lập → triage → task → QA → release đã duyệt → đóng ticket |
