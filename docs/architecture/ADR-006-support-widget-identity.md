# ADR-006: Cơ chế định danh người dùng cuối cho Support Widget SDK

- **Trạng thái:** `PROPOSED` (cần Owner duyệt trước khi triển khai P8-02)
- **Ngày:** 07/12/2026
- **Liên quan:** [P8-01](file:///C:/aidevteam/repo/.agent/tasks/P8-01.md), [SUPPORT_SDK_SPEC.md](file:///C:/aidevteam/repo/docs/architecture/SUPPORT_SDK_SPEC.md), [THREAT_MODEL.md](file:///C:/aidevteam/repo/docs/operations/THREAT_MODEL.md), [ADR-005](file:///C:/aidevteam/repo/docs/architecture/ADR-005-github-oauth.md), `CLAUDE.md §9`

---

## 1. Bối cảnh và vấn đề

Phase 8 tích hợp AI Support Widget vào nhiều sản phẩm phần mềm khác nhau (ví dụ minh hoạ: `demo-erp`, `demo-lms`). Widget chạy trên trình duyệt trong trang của sản phẩm chủ (host app), giao tiếp với Support Gateway của Control Center.

Nếu cho phép trình duyệt gửi trực tiếp `org_id`, `project_id`, `tenant_id` hoặc `user_id` dạng văn bản thô không ký xác thực:
- Bất kỳ ai cũng có thể giả mạo `tenant` hoặc `sub` của người dùng khác (IDOR / cross-tenant leak);
- Tên khách hàng, email, SĐT có thể bị lộ vào log hoặc payload không kiểm soát;
- Một `publishable_key` đặt trong mã nguồn frontend có thể bị sao chép và gọi từ domain lạ nếu không ràng buộc `Origin` và chữ ký phía server.

---

## 2. Quyết định đề xuất

Áp dụng mô hình định danh **hai lớp** cho widget nhúng, kết hợp cô lập bằng `iframe`:

### 2.1 Lớp 1 — Publishable Key (công khai, chỉ định danh môi trường)
- Mỗi `(product, environment)` được cấp một `publishable_key_id` công khai (ví dụ `pk_prd_demoerp_0001`).
- Publishable key **không** phải secret và **không** cấp quyền đọc/ghi dữ liệu ticket hay KB riêng tư.
- Server Control Center dùng `publishable_key_id` để tra cứu `support_product_environments` → `support_products` → suy ra `org_id`, `project_id`, `environment` và `allowed_origins` ở phía server (**không bao giờ** nhận `org_id`/`project_id` từ client).
- Mọi request mang publishable key đều phải qua kiểm tra `Origin` khớp chính xác `allowed_origins` (`isOriginAllowed`) và rate limit theo `(publishable_key_id, IP)`.

### 2.2 Lớp 2 — Identity Token (ký phía backend sản phẩm)
- Khi người dùng đã đăng nhập vào sản phẩm, **backend của sản phẩm** tạo và ký Identity Token bằng **HMAC-SHA256** với secret riêng của environment (`identity_verification_secret_ref`, quản lý theo chuẩn `secret_ref`, tuyệt đối không đưa secret xuống trình duyệt).
- **Định dạng dây (wire format):**
  ```text
  base64url(payloadJSON).base64url(hmacSha256)
  ```
  - `payloadJSON`: JSON UTF-8 mã hoá `base64url` (không padding `=`).
  - `hmacSha256`: 32 byte HMAC-SHA256 tính trên chuỗi `base64url(payloadJSON)` UTF-8, mã hoá `base64url` (không padding `=`).
  - Chọn định dạng gọn thay vì JWT đa thuật toán (`alg: none` / confusion attack) để loại bỏ hoàn toàn bề mặt tấn công đổi `alg` hoặc parse header không tin cậy.
- **Claims bắt buộc (`IdentityTokenClaimsSchema`, `.strict()`):**
  - `v`: `1` (phiên bản cấu trúc token);
  - `product`: `product_slug` (ví dụ `demo-erp`);
  - `env`: `"staging"` | `"production"`;
  - `sub`: mã định danh người dùng **đã pseudonymize** phía sản phẩm (không dùng email, username công khai hay SĐT);
  - `tenant`: **hash** SHA-256 của tenant phía sản phẩm (`^(?:sha256:)?[0-9a-f]{64}$`), không chứa tên khách hàng;
  - `iat`: Unix epoch (giây);
  - `exp`: Unix epoch (giây), bắt buộc `exp > iat` và `exp - iat <= 900` (tối đa **15 phút**);
  - `nonce`: chuỗi ngẫu nhiên chống replay (`[A-Za-z0-9_-]{16,128}`).
  - **Cấm PII:** schema `.strict()` từ chối mọi trường lạ, đặc biệt cấm `email`, `name`, `phone`.

### 2.3 Xác minh phía Control Center (`verifyIdentityToken`)
Thứ tự kiểm tra fail-closed:
1. Kiểm tra định dạng 2 phần `base64url`, kích thước token (`<= 4096` bytes) và secret khác rỗng.
2. Tính HMAC-SHA256 trên `payloadB64`, kiểm tra **độ dài chữ ký bằng nhau** (32 bytes) rồi so sánh hằng thời gian bằng `node:crypto` `timingSafeEqual` trước khi parse JSON.
3. Parse JSON và validate `IdentityTokenClaimsSchema` (`.strict()`, `exp - iat <= 900`).
4. Đối khớp `claims.product` và `claims.env` với bản ghi Product Registry suy ra từ `publishable_key_id`.
5. Kiểm tra `iat <= now + clockSkewSec` và `now < exp + clockSkewSec` (đề xuất mặc định `clockSkewSec = 30`, tối đa `300`).
6. Kiểm tra `nonce` chưa từng xuất hiện trong cửa sổ hiệu lực `[iat - skew, exp + skew]` (lưu server-side ở P8-02+).

### 2.4 Người dùng ẩn danh & phiên hội thoại trong iframe
- **Người dùng ẩn danh** (không có Identity Token): chỉ được phép hỏi FAQ / tra cứu KB công khai của đúng `(product, environment)` khi `Origin` hợp lệ; **không** được xem lịch sử ticket hay dữ liệu tenant. Việc cho phép người dùng ẩn danh gửi bug ticket cần quyết định riêng (`REQUIRES_OWNER_APPROVAL`).
- **Cô lập giao diện:** Widget chạy trong **`iframe`** thuộc origin của Control Center, kèm header `Content-Security-Policy: frame-ancestors <allowed_origins>` động theo environment.
- **Giao tiếp host ↔ iframe:** dùng `window.postMessage` với danh sách thông điệp giới hạn (ví dụ nạp token, cập nhật route/version gợi ý); cả hai phía bắt buộc kiểm tra `event.origin` bằng so khớp chính xác (`isOriginAllowed` / origin Control Center) và `event.source`, tuyệt đối không dùng targetOrigin `"*"` khi truyền token.
- **Phiên hội thoại:** server sinh `conversation_session_id` ngẫu nhiên (32 byte entropy). Khi dùng cookie trên iframe cross-site (nếu khác eTLD+1 với host app), cookie phiên cần `HttpOnly; Secure; SameSite=None` hoặc dùng session token ngắn hạn do iframe giữ trong bộ nhớ (không lưu `localStorage` của host app) — chi tiết triển khai chốt tại P8-02.

---

## 3. Các phương án đã cân nhắc

| Phương án | Đánh giá | Kết luận |
|---|---|---|
| **A. Chỉ dùng Publishable Key + client truyền `user_id`/`tenant_id`** | Dễ bị giả mạo trên trình duyệt, vi phạm cô lập tenant | **Loại bỏ** |
| **B. Bắt buộc SSO / OAuth cho mọi end-user sản phẩm** | Coupling cao với nhiều hệ thống (ERP, LMS…), trải nghiệm gián đoạn (`REQUIRES_OWNER_APPROVAL`) | **Để mở cho tương lai** |
| **C. JWT RS256/EdDSA qua JWKS của từng sản phẩm** | Hỗ trợ xoay khoá không cần chia sẻ secret đối xứng, nhưng đòi hỏi mọi sản phẩm dựng JWKS endpoint và Control Center gọi mạng ra ngoài khi verify | **Chưa chọn ở giai đoạn đầu** (có thể bổ sung `v: 2` sau nếu cần) |
| **D. Publishable Key + HMAC-SHA256 Identity Token (`secret_ref`) + iframe CSP** | Không gọi mạng ngoài khi verify, không chứa PII, tận dụng hạ tầng `secret_ref` sẵn có, dễ triển khai ở backend sản phẩm | **Đề xuất chọn** |

---

## 4. Hệ quả và việc cần Owner quyết định

- **Ưu điểm:** Ngăn giả mạo danh tính/tenant, tách bạch dữ liệu giữa sản phẩm và giữa các tenant, không lộ PII qua token, không phụ thuộc cuộc gọi mạng sang backend sản phẩm lúc verify.
- **Đánh đổi:** Cần quy trình chia sẻ/xoay vòng HMAC secret giữa sản phẩm và Control Center thông qua `secret_ref` (P8-02/ops).
- **Cần Owner phê duyệt (`REQUIRES_OWNER_APPROVAL`):**
  1. Duyệt cơ chế định danh theo ADR-006 để mở khoá P8-02.
  2. Quyết định người dùng ẩn danh có được phép gửi bug ticket hay chỉ tra cứu FAQ.
  3. Quyết định chính sách SSO nếu muốn liên kết tài khoản end-user xuyên sản phẩm.
