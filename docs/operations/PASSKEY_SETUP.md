# Cấu hình Passkey (WebAuthn) và Step-up (SEC-2, ADR-015)

> Không ghi domain thật, secret hay credential vào repository. Chỉ ghi tên biến và giá trị minh hoạ giả (`example.com`).

## 1. Biến môi trường trên VPS — `/etc/aidevteam/app.env`

| Biến | Staging (ví dụ giả) | Production (ví dụ giả) | Quy tắc |
|---|---|---|---|
| `WEBAUTHN_RP_ID` | `<staging-host-hoặc-domain-cha>` | `<production-domain>` | Hostname chữ thường, không có `https://`, cổng hay path. Phải là domain hiện tại hoặc domain cha của `WEBAUTHN_ORIGIN`. |
| `WEBAUTHN_RP_NAME` | `AI Dev Team Control Center (Staging)` | `AI Dev Team Control Center` | Tên hiển thị cho người dùng trên trình duyệt (1–120 ký tự, một dòng). |
| `WEBAUTHN_ORIGIN` | `https://<staging-domain>` | `https://<production-domain>` | Danh sách origin phân tách bằng dấu phẩy. **Bắt buộc `https://`** khi `NODE_ENV=production`. `http://localhost` / `http://127.0.0.1` chỉ được phép ngoài production. |

- **Fail closed:** nếu thiếu bất kỳ biến nào trong 3 biến trên (`WEBAUTHN_RP_ID`, `WEBAUTHN_RP_NAME`, `WEBAUTHN_ORIGIN`), API vẫn khởi động nhưng mọi endpoint `/auth/passkeys/*` và `/auth/step-up/*` trả `503 passkey_unavailable`.
- API **không bao giờ** lấy `rpID` hay `origin` từ header request (`Host`, `Origin`, `X-Forwarded-*`).
- **CSP:** WebAuthn dùng API trình duyệt và request cùng origin qua Next.js rewrite (`/auth/*`); không cần mở rộng `Content-Security-Policy`.

## 2. Quy trình đăng ký và step-up (người dùng)

1. Đăng nhập qua GitHub OAuth.
2. Mở trang **Hồ sơ** (`/profile`) → mục **Bảo mật tài khoản** → **Thêm passkey**.
3. Khi thực hiện thao tác nhạy cảm (đặt/thay/xoá encrypted provider API key ở SEC-3), trình duyệt gọi `performStepUp()` với `userVerification: "required"`.
4. Step-up gắn với **session hiện tại**, hiệu lực **5 phút**. Đổi session khác hoặc hết 5 phút → `403 step_up_required`.

## 3. Thu hồi passkey khi người dùng mất thiết bị (Admin CLI)

> Theo quyết định D-2026-12-25-04: không dùng mã khôi phục. Người thực hiện phải có trong `user_allowlist`. Mọi thao tác ghi `audit_events` (`auth.passkey_revoked`).

1. Liệt kê passkey hiện có của người dùng theo `github_user_id` số (không trả public key):

```bash
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js passkey list <github_user_id>
```

2. Thu hồi một passkey cụ thể (theo `id` UUID hoặc `credential_id` base64url) hoặc toàn bộ (`all`):

```bash
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js passkey revoke <github_user_id> <credential_id|all> <actor_github_user_id>
```

3. Thu hồi passkey đồng thời xoá trạng thái step-up đang gắn với passkey đó trên mọi session. Người dùng đăng nhập lại bằng GitHub OAuth và đăng ký passkey mới tại `/profile`.

## 4. Thư viện WebAuthn đã pin (SEC-2)

- `@simplewebauthn/server` `14.2.1` (MIT) trong `apps/api`: dùng `generateRegistrationOptions`, `verifyRegistrationResponse`, `generateAuthenticationOptions`, `verifyAuthenticationResponse` (chọn vì chuẩn WebAuthn L3 đầy đủ, hỗ trợ TypeScript `.d.ts` rõ ràng, không tự cài đặt cryptography WebAuthn/CBOR/COSE thủ công).
- `@simplewebauthn/browser` `14.2.0` (MIT) trong `apps/web`: dùng `browserSupportsWebAuthn`, `startRegistration`, `startAuthentication`, `WebAuthnError`.

## Chặn đăng ký passkey khi session bị đánh cắp

- **Passkey đầu tiên:** chỉ đăng ký được từ một phiên đăng nhập GitHub mới, tạo không quá 15 phút trước (`FIRST_PASSKEY_FRESH_LOGIN_SECONDS`). Phiên cũ hơn nhận `403 fresh_login_required`; người dùng phải đăng xuất rồi đăng nhập lại.
- **Passkey thứ hai trở đi:** phải xác thực lại (step-up) bằng một passkey đang có, trong vòng 5 phút. Thiếu bước này thì nhận `403 step_up_required`.
- **Xoá passkey:** cũng phải step-up. Người dùng mất hết passkey thì nhờ platform admin thu hồi bằng `admin passkey revoke`, rồi đăng nhập lại để đăng ký passkey mới.
- **Rủi ro còn lại:** kẻ có được một phiên đăng nhập mới (dưới 15 phút) của người dùng chưa có passkey nào vẫn đăng ký được passkey. Audit `auth.passkey_registered` ghi lại sự việc. Khi đã cấu hình `notification_channels`, mỗi lần đăng ký passkey nên gửi thông báo.
