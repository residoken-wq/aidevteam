# P0-03 — Threat Model (Release 0.1)

> Ngày: 26/11/2026 · Phạm vi: Control Center Release 0.1 (CLAUDE.md §5.2). Trạng thái biện pháp: `ENFORCEMENT_VERIFIED` chỉ khi có test tự động; `IMPLEMENTATION_PENDING` khi chưa có code; `OPS` khi phụ thuộc cấu hình vận hành.

## 1. Tài sản và ranh giới tin cậy

```text
Internet ─HTTPS─▶ NPM 192.168.250.10 ─HTTP LAN─▶ web 192.168.250.40:3301 ─compose net─▶ api ─▶ PostgreSQL
                                                                                  │
GitHub (OAuth, ghcr.io) ◀──────────────────────────────────────────────────────────┘
Người vận hành ─SSH─▶ VPS (deploy.sh, admin CLI)        CI (GitHub Actions) ─▶ ghcr.io
```

| Tài sản | Vì sao quan trọng |
|---|---|
| Session, OAuth client secret | Chiếm quyền đăng nhập |
| Role bindings, allowlist | Leo thang quyền |
| Audit log, release approvals | Bằng chứng kiểm soát; giả mạo = mất khả năng truy vết |
| `secret_ref` (sau này: secret của worker) | Lộ credential sản phẩm khác |
| Image + digest, `deploy.sh` | Đưa mã chưa duyệt lên production |
| Dữ liệu task/ticket/log agent | Dữ liệu không tin cậy, nguồn prompt injection |

## 2. Mối đe dọa và biện pháp

| ID | Mối đe dọa | Biện pháp hiện có | Trạng thái | Còn lại |
|---|---|---|---|---|
| T-01 | **Prompt injection** từ nội dung task/issue/log/output agent | 0.1 chỉ có mock worker, không gọi AI provider; bộ prompt AGY coi dữ liệu là không tin cậy (`docs/agy-prompts/00_SYSTEM_CONTEXT.md`) | Không áp dụng runtime ở 0.1 | Khi có worker thật: tách chỉ dẫn/dữ liệu, giới hạn tool theo role (§9) |
| T-02 | **Lộ credential qua biến môi trường worker** (router v0.1 §6.2-1 `os.environ.copy()`) | `secret_ref` bắt buộc tiền tố `AIDEV_SECRET_` → allowlist được (SECRETS.md) | `IMPLEMENTATION_PENDING` (worker thật sau 0.1) | Test allowlist env khi làm worker-runtime |
| T-03 | Lộ secret/PII qua log, response, audit | Redactor + `RedactingLogger`; lỗi 500 trả chung chung; metadata audit được che | `ENFORCEMENT_VERIFIED` (`redaction.test.ts`, `logger.test.ts`) | Heuristic, không bắt hết |
| T-04 | Lưu secret thật trong DB | `secret_ref` định dạng chặt, từ chối chuỗi giống secret | `ENFORCEMENT_VERIFIED` ở mức schema | Áp dụng khi có P2-07/P2-08 |
| T-05 | **Tenant leak** (IDOR, cross-org) | Org lấy từ session; truy vấn lọc `org_id`; org khác → 404; FK cùng org cho role binding | `ENFORCEMENT_VERIFIED` (`rbac.test.ts`, `constraints.test.ts`) | Mọi route CRUD mới phải theo mẫu |
| T-06 | Leo thang quyền / route quên phân quyền | Guard toàn cục mặc định từ chối; role chỉ gán bằng CLI có audit | `ENFORCEMENT_VERIFIED` | Ai có SSH VPS có thể gán role (kiểm soát vận hành) |
| T-07 | Login CSRF / chiếm session | `state` gắn cookie + DB dùng 1 lần; PKCE S256; cookie `__Host-` HttpOnly Secure Lax; session hash; logout POST + Origin | `ENFORCEMENT_VERIFIED` (`auth.test.ts`) | — |
| T-08 | CSRF trên API ghi | Guard yêu cầu `Origin` khớp cho mọi method ghi | `ENFORCEMENT_VERIFIED` | — |
| T-09 | Flood đăng nhập | 5 lần / 15 phút / IP | `ENFORCEMENT_VERIFIED`; phụ thuộc NPM đặt `X-Forwarded-For` | `OPS`: kiểm tra trên VPS |
| T-10 | Giả `X-Forwarded-For` / vào thẳng `:3301` bỏ qua NPM | `trust proxy` chỉ subnet nội bộ; rule `DOCKER-USER` chỉ cho NPM | Code: verified; firewall: `OPS` (chưa chạy) | Chạy rule trên VPS |
| T-11 | **CI bypass** (merge không qua check, sửa workflow) | Required check `ci` đã định nghĩa; action pin SHA; workflow không dùng secret ngoài `GITHUB_TOKEN` | `DEFINED – NOT ENFORCED (plan: free)` | Branch protection sau khi nâng Pro (O-02) |
| T-12 | **Giả mạo approval** (R-11: Owner chưa bật 2FA) | 0.1: approval thủ công trên PR manifest, `deploy.sh` chỉ nhận digest + link comment; bảng `release_approvals` không sửa/xóa được; Approval Center chỉ đọc (O-07) | DB: verified; quy trình: `OPS` | Bật 2FA; notification cho mọi `/approve-*` trước khi có approval service (O-08) |
| T-13 | Deploy image chưa duyệt | Chỉ nhận digest; không auto-pull; người vận hành đối chiếu digest | `ENFORCEMENT_VERIFIED` (`test_deploy.sh`) | Đối chiếu là bước thủ công |
| T-14 | **Audit tampering** | Trigger chặn UPDATE/DELETE/TRUNCATE; không có route sửa | `ENFORCEMENT_VERIFIED` (`constraints.test.ts`) | Chủ sở hữu bảng vẫn `DROP TRIGGER` được → tách role DB (`CHƯA CẤU HÌNH`); tamper-evidence nâng cao sau 0.1 |
| T-15 | **Webhook replay / giả mạo** | 0.1 **không nhận webhook** | Không áp dụng | Khi có approval service (P6-05): HMAC, chống replay, dedupe (§9) |
| T-16 | Supply chain (dependency, image) | Pin phiên bản + lockfile; base image theo digest; action theo SHA | Một phần | SCA + secret scan trong CI (phần còn lại của P1-09) |
| T-17 | Lộ client secret OAuth | Chỉ trong `/etc/aidevteam/app.env` (600); không vào repo/chat | `OPS` | — |

## 3. Ngoài phạm vi 0.1
Worker thật/AGY, approval service xác minh comment, webhook, CSKH, multi-region.

## Owner cần kiểm tra
- [ ] T-10, T-12, T-14, T-17: các biện pháp vận hành chưa làm.
- [ ] T-11: nâng GitHub Pro + bật branch protection trước 04/12.
- [ ] T-16: có cần SCA/secret scan trước 05/12 không (đề xuất: có).

## Support widget (P8)

> Đặc tả chi tiết: [SUPPORT_SDK_SPEC.md](../architecture/SUPPORT_SDK_SPEC.md) · Quyết định định danh: [ADR-006](../architecture/ADR-006-support-widget-identity.md) · Contracts: [support-registry.ts](../../packages/contracts/src/support-registry.ts), [support-identity.ts](../../packages/contracts/src/support-identity.ts) (server-only).

| ID | Mối đe doạ | Biện pháp | Trạng thái | Còn lại |
|---|---|---|---|---|
| T-P8-01 | **Giả mạo Identity Token** (leo thang thành người dùng/tenant khác) | HMAC-SHA256 dùng secret riêng từng environment qua `secret_ref` allowlist (`env:AIDEV_SECRET_SUPPORT_*` / `file:/run/secrets/support-*` trong `secret-resolver.ts`, fail closed), `timingSafeEqual`, `exp - iat <= 900s`, `support_token_nonces` (`ON CONFLICT DO NOTHING`) chống replay, đối khớp `product`/`env` | `ENFORCEMENT_VERIFIED` ở contracts (`support-registry.test.ts`); tích hợp gateway P8-02A (`support-gateway.test.ts`, chờ merge 0038 để chạy full integration) | Xoay vòng secret định kỳ (`OPS`) |
| T-P8-02 | **Đánh cắp / lạm dụng Publishable Key** | Publishable key (`pk_stg_*`/`pk_prd_*` do server sinh) không cấp quyền đọc dữ liệu; kiểm tra `isOriginAllowed(host_origin, allowed_origins)` ở handshake như **lớp phòng thủ bổ sung**; chốt thật là CSP `frame-ancestors` động trên `/embed` qua `GET /support/embed/frame-policy` + `apps/web/proxy.ts` (`frame-ancestors 'none'` khi key sai/tắt); rate limit theo key + IP | `ENFORCEMENT_VERIFIED` ở API integration (`support-gateway.test.ts`) và web unit (`security-headers.test.ts`); E2E trình duyệt `tests/e2e/support-embed.e2e.cjs` đã viết, chờ CI Linux chạy (`run-local.sh`) | Chạy E2E trình duyệt trong CI Linux (`e2e` job) |
| T-P8-03 | **Clickjacking / XSS nhúng widget** | Chạy widget trong `iframe` sandbox (`allow-scripts allow-same-origin allow-forms`, `referrerpolicy="no-referrer"`), CSP `frame-ancestors` động + `script-src 'self' 'nonce-…'` (cấm `unsafe-inline`/`unsafe-eval`), kiểm tra `event.origin` & `event.source` chặt trên `postMessage` (không `targetOrigin "*"`); `conversation_token` giữ trong bộ nhớ JS (không storage/cookie), render văn bản thuần | `ENFORCEMENT_VERIFIED` ở unit (`security-headers.test.ts`, `embed-client.test.ts`, `packages/support-sdk`); E2E trình duyệt `tests/e2e/support-embed.e2e.cjs` đã viết, chờ CI Linux chạy | Chạy E2E trình duyệt trong CI Linux (`e2e` job) |
| T-P8-04 | **Prompt injection từ nội dung người dùng** | Coi toàn bộ chat/metadata/tên lỗi từ widget là dữ liệu không tin cậy (CLAUDE.md §2-9); tách chỉ dẫn hệ thống, không cho LLM ghi repo trực tiếp từ ticket; P8-02A chưa bật AI | `IMPLEMENTATION_PENDING` (P8-03/P8-05/P8-08) | Test tách prompt và tool boundary ở P8-05/P8-08 |
| T-P8-05 | **Lộ dữ liệu giữa các tenant / product hoặc lộ PII** | `org_id`/`project_id` lấy phía server từ `publishable_key_id`, `tenant` là hash trong token đã ký, cấm `email`/`name`/`phone` trong claims, `redact()` trước khi lưu `support_messages`, từ chối `422` khi KB có PII/secret (`redact()`), hội thoại lọc chặt `(org_id, product_env_id, tenant_hash, subject_ref)`, Bearer token map 1-1 `conversation_id`, plaintext secret không cache/log/trả API; KB lọc `(org_id, product_id, status = 'approved')`, bất biến sau khi duyệt (trigger DB), `release_version_unverified` chỉ đọc tài liệu không giới hạn phiên bản; Ticket (`support_tickets`, `0041`): ẩn danh bị chặn `403 anonymous_ticket_not_allowed`, `evidence` JSON (độ sâu ≤ 5, ≤ 200 khoá, ≤ 64 KiB) chỉ lưu khi `evidence_consent = true` (DB CHECK `evidence IS NULL OR evidence_consent = true`, API `422 evidence_consent_required`), `redactDeep` cho `title`/`description`/`evidence` trước khi lưu DB và trước khi log, `GET /support/embed/tickets` lọc `(org_id, product_env_id, tenant_hash, end_user_ref)`, end-user DTO bỏ `tenant_hash`/`end_user_ref`/`org_id`, admin đọc cần `support_product:write` (`org_admin`) và ghi audit `support_ticket.read` không chép nội dung; retention 90 ngày, job xoá D-3 (`SUPPORT_GATEWAY.md` §5.1, `support-retention.test.ts`) | Contracts + gateway P8-02A (`support-gateway.test.ts`); KB tra cứu P8-03A `ENFORCEMENT_VERIFIED` (`support-kb-migration.test.ts`, `support-kb.test.ts`); Ticket P8-04A `ENFORCEMENT_VERIFIED` (`support-tickets-migration.test.ts`, `support-tickets.test.ts`, `support-ticket.test.ts`); KB LLM/RAG P8-03B & ticket file/retention P8-04B `IMPLEMENTATION_PENDING` | Test cross-tenant LLM/RAG P8-03B, P8-04B (evidence file/ảnh, retention, ẩn danh chờ Owner), P10-02 |
| T-P8-06 | **Lạm dụng gửi spam / DoS qua widget** | Giới hạn kích thước payload (`body <= 4000`, token `<= 4096`), rate limit DB theo IP/key/hội thoại (`429` + `Retry-After`), ẩn danh không xem lịch sử hội thoại | Gateway rate limit + validation P8-02A; bug intake `IMPLEMENTATION_PENDING` (P8-04) | Quyết định Owner về quyền gửi bug của người dùng ẩn danh (`REQUIRES_OWNER_APPROVAL`, Q3) |

## Key mã hoá envelope & passkey (ADR-015)

> Đặc tả chi tiết: [ADR-015](../architecture/ADR-015-encrypted-provider-keys-ui.md) §2.1, §2.3, §2.5, §4 · Runbook xoay KEK: [KEK_ROTATION.md](KEK_ROTATION.md).

| ID | Mối đe doạ | Biện pháp | Trạng thái | Còn lại |
|---|---|---|---|---|
| T-SEC-01 | **Lộ cả DB lẫn KEK** (lộ toàn bộ provider API key mã hoá trong `provider_secrets`) | KEK 256-bit chỉ đặt trên host dưới dạng file mount chỉ đọc (`:ro`), quyền `0400` (loader từ chối symlink và quyền mở cho group/other); backup DB không chứa KEK; backup ngoài VPS mã hoá bằng `age` (R-33); AAD ràng buộc `(org_id, provider_account_id, kek_version)` chống chép ciphertext sang account/org khác; xoay KEK qua `admin provider secret rewrap` (`KEK_ROTATION.md`) | Mã hoá/loader/resolver/rewrap: `ENFORCEMENT_VERIFIED` (`provider-secret-envelope.test.ts`, `provider-secrets.test.ts`, `provider-secret-rewrap.test.ts`); file trên VPS: `OPS` (`UNVERIFIED`) | Cấu hình thư mục KEK mount `:ro` trên VPS và chạy xoay KEK theo định kỳ |
| T-SEC-02 | **RCE ở tiến trình `api`** (hoặc `worker` có nạp KEK) | Tiến trình giữ KEK trong bộ nhớ để giải mã `db:<uuid>` khi chạy agent; bề mặt rủi ro tương đương `env:`/`file:` và không tăng thêm (ADR-015 §4); container chạy `read_only: true`, `no-new-privileges:true`, `cap_drop: [ALL]`, mount KEK `:ro`; module envelope không cache plaintext/DEK và xoá trắng buffer (`fill(0)`) ngay sau khi dùng; `redact()` chặn lộ key ra log/response/audit | Không cache, zero buffer, không lộ log/audit: `ENFORCEMENT_VERIFIED` (`provider-secret-envelope.test.ts`, `provider-secrets.test.ts`); container hardening: `OPS` | Duy trì `pnpm audit` và giảm thiểu bề mặt RCE trong `api`/`worker` |
| T-SEC-03 | **Lộ bản backup DB** (backup không chứa KEK) | `deploy/backup.sh` chỉ dump PostgreSQL (`pg_dump`), file KEK nằm ngoài DB trên host (`/etc/aidevteam/secrets`), tách biệt khỏi bản dump; backup ngoài VPS được mã hoá bằng `age` (`docs/operations/BACKUP_OFFSITE.md`, R-33). Chỉ có bản dump DB không thể giải mã `provider_secrets` | Schema không cột plaintext: `ENFORCEMENT_VERIFIED` (`provider-secrets-migration.test.ts`); backup offsite `age`: `OPS` (`CHƯA CẤU HÌNH` ngoài VPS) | Hoàn tất cấu hình backup offsite `age` (R-33); không gom thư mục KEK vào bản backup DB |
| T-SEC-04 | **Stolen session và passkey (SEC-2)** (chiếm session để đặt/thay/xoá provider API key) | Đăng nhập GitHub OAuth không chứng minh người dùng vừa qua 2FA; mọi thao tác ghi/xoá key (`PUT`/`DELETE /provider-accounts/:id/secret`) bắt buộc step-up WebAuthn passkey (`userVerification: "required"`) gắn với `sessions.id` hiện tại và TTL 5 phút, challenge dùng một lần, RP ID & origin lấy từ cấu hình server; mất passkey thu hồi qua platform admin. Không có HTTPS thì step-up và đặt key tắt (fail closed) | `IMPLEMENTATION_PENDING` (chờ SEC-2 WebAuthn và SEC-3 secret API/UI; hiện mới có SEC-1 và SEC-4) | Triển khai & kiểm thử WebAuthn step-up (SEC-2) và ràng buộc step-up/RBAC trên endpoint secret (SEC-3) |
