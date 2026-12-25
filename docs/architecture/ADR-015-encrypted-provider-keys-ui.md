# ADR-015: Nhập provider API key trên UI, mã hoá trong DB, xác thực lại bằng passkey

- **Trạng thái:** `ACCEPTED` (Owner merge PR #384 ngày 25/12/2026; các điểm mở §8 chốt theo D-2026-12-25-04).
- **Ngày:** 25/12/2026
- **Người soạn:** Claude (AI)
- **Định hướng đã chọn:** D-2026-12-25-03. Owner chọn hướng mã hoá envelope, passkey và cho `org_admin` tự đặt key của org mình.
- **Sửa đổi:**
  - [ADR-010](ADR-010-provider-identity-budget-per-org.md) §2.2 điểm 2: "chỉ Platform Operator đặt `secret_ref` qua admin CLI".
  - [ADR-007](ADR-007-multi-claude-api-keys.md) §4.1: "key chỉ nằm trên host Control Center".
- **Liên quan:** ADR-005 (GitHub OAuth), ADR-013 (proxy LLM dùng key theo org), MO-06/MO-06b (resolver `secret_ref`).

---

## 1. Bối cảnh

Theo ADR-007 và ADR-010, mỗi lần thêm hay đổi provider API key (ví dụ key Anthropic của một org mới), Platform Operator phải:

1. đặt key vào `app.env` hoặc `/run/secrets/anthropic-<tên>` trên VPS;
2. chạy `admin provider secret-ref set` qua `docker compose run` trên VPS.

Hệ quả:

- Mỗi org mới, mỗi lần đổi hay thu hồi key đều phải SSH vào VPS. Cách này không mở rộng được khi có nhiều org.
- `org_admin` không tự phục vụ được. Họ phải gửi key cho Platform Operator qua một kênh khác, và chính kênh đó lại là một điểm có thể lộ key.
- Đăng nhập GitHub OAuth (ADR-005) không chứng minh người dùng vừa qua MFA. GitHub OAuth App không có tham số buộc nhập lại 2FA (**UNVERIFIED**, cần đối chiếu tài liệu GitHub OAuth khi làm SEC-2). Vì vậy không thể dựa vào GitHub cho thao tác nhạy cảm.

## 2. Quyết định đề xuất

### 2.1 Lưu key bằng mã hoá envelope

- Bảng mới `provider_secrets`:

  | Cột | Ý nghĩa |
  |---|---|
  | `id` | Khoá chính |
  | `org_id` | Org sở hữu |
  | `provider_account_id` | Tài khoản provider, unique |
  | `ciphertext`, `nonce`, `auth_tag` | Key đã mã hoá |
  | `wrapped_dek` | DEK đã bọc bằng KEK |
  | `kek_version` | Phiên bản KEK dùng để bọc |
  | `key_hint` | 4 ký tự cuối |
  | `created_by_github_user_id` | Người đặt |
  | `created_at`, `rotated_at` | Thời điểm |

  Không có cột nào chứa plaintext.
- **DEK:** mỗi key một DEK ngẫu nhiên 256-bit. Key được mã hoá bằng AES-256-GCM qua `node:crypto`. Nonce 96-bit ngẫu nhiên. AAD gồm `org_id`, `provider_account_id`, `kek_version`, nhờ đó không chép ciphertext sang account hoặc org khác được.
- **KEK:** 256-bit, đặt **một lần** trên host Control Center bằng file mount chỉ đọc, ví dụ `/run/secrets/aidev-kek-v<N>`. KEK không nằm trong DB, repo, log hay image.
  - Thiếu KEK: chức năng đặt key trên UI tắt, resolver `db:` fail closed. Hai dạng `env:` và `file:` vẫn chạy.
  - Đổi KEK (§2.5) là việc duy nhất còn cần vào VPS.
- `secret_ref` của account trỏ tới bản ghi đã mã hoá bằng dạng mới `db:<provider_secret_id>`.
  - Hai dạng `env:AIDEV_SECRET_ANTHROPIC_<TÊN>` và `file:/run/secrets/anthropic-<tên>` vẫn giữ để tương thích.
  - Unique index trên `secret_ref` (ADR-010) vẫn áp dụng.
- **Resolver:**
  - đọc bằng `WHERE id = $1 AND org_id = $2 AND provider_account_id = $3`;
  - giải mã trong bộ nhớ, không cache, không log;
  - sai AAD, sai tag hoặc thiếu KEK → `provider_key_unavailable` (fail closed).

### 2.2 Ô nhập key chỉ ghi

- API mới:

  | Method | Endpoint |
  |---|---|
  | `PUT` | `/provider-accounts/:id/secret` |
  | `DELETE` | `/provider-accounts/:id/secret` |

  Body chỉ có `apiKey`. Response **không bao giờ** trả key, chỉ trả `{ status, keyHint, updatedAt }`.
- **UI:**
  - hiện "Đã cấu hình · …abcd · ngày đặt";
  - có nút "Thay key" và "Xoá key";
  - ô nhập là password field, xoá giá trị khỏi state ngay sau khi gửi.
- **Kiểm tra trước khi lưu:**
  - độ dài và ký tự hợp lệ;
  - với Anthropic, kiểm tra tiền tố (**UNVERIFIED**, đối chiếu tài liệu Anthropic khi làm SEC-1);
  - không gọi mạng để thử key ở bước lưu.
- Provider không dùng key (google/agy ở chế độ `assisted`, ADR-010 §2.3) hiện "Không cần", không hiện "Chưa có".

### 2.3 Xác thực lại bằng passkey (WebAuthn)

- **Đăng ký passkey:**
  - người dùng đã đăng nhập đăng ký một hoặc nhiều passkey;
  - bảng `webauthn_credentials` gồm `user_id`, `credential_id`, `public_key`, `sign_count`, `transports`, `created_at`, `last_used_at`;
  - challenge lưu phía server, dùng một lần, hết hạn sau 5 phút.
- **Step-up:**
  - **mỗi lần** đặt, thay hoặc xoá key, người dùng phải xác thực passkey;
  - lần xác thực có `userVerification: "required"`, gắn với session hiện tại (`sessions.id`) và có hiệu lực 5 phút;
  - endpoint `PUT`/`DELETE` secret trả `403 step_up_required` nếu thiếu hoặc hết hạn.
- **RP ID và origin:**
  - lấy từ cấu hình server (domain production/staging), không lấy từ header request;
  - giá trị domain đặt trong cấu hình, không ghi vào repo.
- **Thư viện:** dự kiến dùng `@simplewebauthn/server` và `@simplewebauthn/browser`. Phiên bản, license và API phải đối chiếu tài liệu chính thức khi làm SEC-2 (**UNVERIFIED**), sau đó pin trong lockfile.
- **Mất passkey:**
  - platform admin thu hồi passkey của người dùng qua admin CLI hoặc UI platform, có audit;
  - người dùng đăng ký lại sau khi đăng nhập.
  - Không có mã khôi phục ở giai đoạn này.
- **Quan hệ với RBAC:** passkey không thay đăng nhập GitHub OAuth và không cấp quyền gì thêm. Nó chỉ xác nhận lại danh tính trước thao tác nhạy cảm.

### 2.4 Ai được đặt key

| Vai trò | Quyền với key của provider account |
|---|---|
| `org_admin` của chính org đó | Đặt, thay, xoá (cần step-up passkey) |
| Platform admin | Đặt, thay, xoá cho mọi org (cần step-up passkey) |
| `maintainer`, `viewer` | Chỉ xem trạng thái `configured`/`missing` và `keyHint` |

- `org_id` lấy từ session, không lấy từ body.
- Account phải thuộc org của session (`WHERE id = $1 AND org_id = $2`).
- Account phải ở trạng thái giấy phép `approved` và chưa lưu trữ.
- Fallback sang key mặc định (ADR-007 Q2 = B) vẫn **chỉ dành cho org mặc định**, không đổi.

### 2.5 Audit, thông báo, đổi KEK

- **Audit:**
  - `provider.secret_set`, `provider.secret_rotated`, `provider.secret_cleared`, `auth.passkey_registered`, `auth.passkey_revoked`, `auth.step_up_succeeded`, `auth.step_up_failed`;
  - metadata gồm `account_id`, `provider`, `key_hint`, `kek_version`;
  - **không** ghi key, DEK hay ciphertext.
- **Thông báo:** mọi lần đặt, thay hoặc xoá key gửi thông báo tới các `org_admin` của org và platform admin, qua kênh thông báo hiện có. Thông báo chỉ để biết, không phải approval (CLAUDE.md §2.7).
- **Đổi KEK:**
  - admin CLI `provider secret rewrap --to-kek <N>` bọc lại DEK bằng KEK mới trong transaction, theo lô;
  - KEK cũ chỉ gỡ khỏi host khi không còn bản ghi nào dùng `kek_version` cũ;
  - CLI chạy trên VPS, đây là thao tác hiếm.

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Envelope trong PostgreSQL, KEK là file trên host, step-up passkey | **Đề xuất.** Không thêm hạ tầng, `org_admin` tự phục vụ, chỉ việc đổi KEK còn cần VPS |
| B. Secret manager ngoài (Vault, Infisical, KMS của cloud) | Không chọn lúc này: thêm một hệ thống phải vận hành, thêm chi phí và điểm hỏng. Có thể chuyển sau, vì `secret_ref` đã là tham chiếu |
| C. Giữ admin CLI (ADR-010) | Không chọn: Owner đánh giá là không mở rộng được |
| D. Step-up bằng TOTP | Không chọn: dễ bị phishing hơn passkey. Owner chọn passkey |
| E. Dựa vào 2FA của GitHub | Không chọn: OAuth App không chứng minh được người dùng vừa qua 2FA (UNVERIFIED, §1) |

## 4. Rủi ro và giới hạn

- **Lộ cả DB lẫn KEK** thì lộ toàn bộ key. Giảm thiểu bằng cách:
  - KEK chỉ nằm trên host, mount chỉ đọc;
  - backup DB (`deploy/backup.sh`) không chứa KEK;
  - backup ngoài VPS đã mã hoá bằng `age` (R-33).

  Cần ghi vào `THREAT_MODEL.md`.
- **Tiến trình `api` giữ KEK trong bộ nhớ.** Lỗ hổng RCE ở `api` có thể đọc được key. Rủi ro này đã có sẵn với `env:`/`file:` và không tăng thêm.
- **Passkey cần HTTPS và RP ID đúng domain.** Staging và production cần cấu hình riêng. Môi trường không có HTTPS thì step-up tắt và chức năng đặt key tắt theo (fail closed).
- Ở giai đoạn 1, **người duyệt release vẫn chỉ dùng comment `/approve-*`**. Passkey ở ADR này không dùng cho approval release.

## 5. Migration và tương thích

- **Additive:**
  - bảng `provider_secrets`;
  - bảng `webauthn_credentials`;
  - bảng `webauthn_challenges`, hoặc cột trong `sessions` cho step-up (chọn khi làm SEC-2).

  Có migration down và test hai chiều.
- `secret_ref` dạng `env:`/`file:` đang dùng vẫn chạy. Không tự chuyển dữ liệu cũ sang `db:`. `org_admin` chủ động thay key trên UI.
- Allowlist `isAnthropicSecretRefAllowed` thêm dạng `db:<uuid>`. Dạng `db:` chỉ được tạo qua API secret, không nhận qua admin CLI `secret-ref set`.

## 6. Kế hoạch triển khai

| Task | Nội dung | Chạm | Review |
|---|---|---|---|
| **SEC-1** | Bảng `provider_secrets` + migration; module mã hoá envelope (AES-256-GCM, AAD); resolver `db:`; nạp KEK từ file; test mã hoá, giải mã, sai AAD, thiếu KEK, cross-org | `packages/db`, `apps/api/src/providers`, `packages/contracts` | **Owner**: migration, `secret_ref`, redact |
| **SEC-2** | WebAuthn: đăng ký, liệt kê, thu hồi passkey; step-up gắn session, TTL 5 phút; admin CLI thu hồi passkey; test challenge dùng một lần, sai origin hoặc RP ID, hết hạn, session khác | `apps/api` (auth), `packages/db`, `apps/web` | **Owner**: auth, migration, dependency mới |
| **SEC-3** | API `PUT`/`DELETE /provider-accounts/:id/secret` (bắt buộc step-up, RBAC `org_admin`/platform admin); UI chỉ ghi; nhãn "Không cần" cho provider không dùng key; audit và thông báo; test không lộ key trong API, log hay UI | `apps/api`, `apps/web` | **Owner**: `secret_ref`, RBAC |
| **SEC-4** | Admin CLI `provider secret rewrap`; runbook đổi KEK; cập nhật `THREAT_MODEL.md` và `ENVIRONMENT_INVENTORY.md` (chỉ ghi tên file KEK, không ghi giá trị) | `packages/db/src/admin.ts`, `docs/operations` | **Owner** |

**Thứ tự:** SEC-1 → SEC-2 → SEC-3 → SEC-4. SEC-1 và SEC-2 có thể làm song song.

## 7. Test bắt buộc

- Plaintext key không xuất hiện trong DB (quét bảng), response, log hay audit.
- Ciphertext của account A chép sang account B, hoặc sang org khác, thì giải mã thất bại.
- Cùng một key được mã hoá hai lần cho ra hai ciphertext khác nhau (nonce ngẫu nhiên).
- `PUT` secret thiếu step-up, step-up hết hạn, hoặc step-up của session khác → `403`.
- `maintainer`/`viewer`, hoặc `org_admin` của org khác → `403`/`404`.
- Thiếu KEK → API secret trả `503 secret_store_unavailable`, resolver `db:` fail closed, `env:`/`file:` vẫn chạy.
- Đổi KEK xong thì mọi key vẫn giải mã được và không còn bản ghi nào dùng `kek_version` cũ.

## 8. Điểm mở và quyết định của Owner

| Điểm | Quyết định |
|---|---|
| KEK là file trên host (đặt một lần) hay KMS của cloud | **File trên host** (D-2026-12-25-04) |
| TTL step-up | **5 phút** (D-2026-12-25-04) |
| Mã khôi phục passkey | **Không cần**. Mất passkey thì platform admin thu hồi, người dùng đăng ký lại (D-2026-12-25-04) |
| Kênh thông báo khi đổi key | **Còn mở**. `notification_channels` đang `[]` (CHƯA CẤU HÌNH), phải chọn trước khi bật SEC-3 trên production |
