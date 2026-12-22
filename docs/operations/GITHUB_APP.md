# P5-01: GitHub App cho Control Center

> **Trạng thái:** ma trận quyền giai đoạn 1 **Owner đã duyệt** (D-2026-12-01-04). App đã đăng ký: tên `conixaicenter`, App ID `6002521`. Installation ID `187716338`, cài trên 5 repo đã chọn (tên repo không ghi vào repo public, R-28). Giai đoạn 2 **Owner đã duyệt** (D-2026-12-01-06): Pull requests, Issues, Checks Read & write; Contents giữ Read-only. **Giai đoạn 3 Owner đã duyệt** (D-2026-12-12-13, D-6): **Contents Read & write** để agent đẩy branch `ai/*` và mở PR draft. Trạng thái trên GitHub: `CHƯA CẤU HÌNH` cho tới khi Owner đổi quyền App và chấp nhận lại installation.
>
> **Ai làm:** Owner (`residoken-wq`) đăng ký và cài đặt App trên GitHub. Claude không thao tác cấu hình GitHub (CLAUDE.md §7).
>
> **Liên quan:** P5-02 (nhận webhook), P5-03 (đồng bộ), P5-04/05 (issue, PR), P5-07 (check `claude-review`), CLAUDE.md §2-4, §9; R-31.

## 1. Vì sao dùng GitHub App

- **Không dùng token cá nhân của Owner trong automation** (CLAUDE.md §2-4).
  - App có định danh riêng, cấp quyền theo từng repository.
  - Token cài đặt (installation token) ngắn hạn, được sinh từ private key của App.
- **Check run chỉ tạo được qua GitHub App.**
  - Endpoint tạo check run (`POST /repos/{owner}/{repo}/check-runs`) dùng quyền "Checks: write".
  - P5-07 cần ghim nguồn check (source app pinning), để `claude-review` không bị giả mạo bởi workflow hay người khác.
  - Khẳng định "chỉ App tạo được check run" theo hiểu biết chung về GitHub API, `UNVERIFIED`. Trang tài liệu đã đọc chỉ liệt kê token type UAT/IAT cho endpoint này.

## 2. Ma trận quyền đề xuất (least privilege, cấp theo giai đoạn)

Tên quyền và mức truy cập theo trang đăng ký App ("Read-only", "Read & write", "No access"). Nguồn:
- https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app
- https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps

Mức quyền chính xác của từng endpoint cần đối chiếu lại trên trang thứ hai lúc đăng ký (`UNVERIFIED`: chỉ đọc được bản tóm tắt).

| Quyền repository | Giai đoạn 1 (P5-02, P5-03, P5-11: chỉ đọc) | Giai đoạn 2 (P5-04, P5-05, P5-07) | Lý do |
|---|---|---|---|
| Metadata | Read-only | Read-only | Bắt buộc để đọc thông tin repo (kiểm tra lại xem UI có tự chọn không) |
| Pull requests | Read-only | **Read & write** | P5-03 đồng bộ PR; P5-05 tạo PR gắn Task ID |
| Issues | Read-only | **Read & write** | P5-03 đồng bộ issue; P5-04 tạo issue từ task contract đã duyệt |
| Checks | Read-only | **Read & write** | P5-03 đọc check; P5-07 đăng check `claude-review` |
| Commit statuses | Read-only | Read-only | Đọc trạng thái CI |
| Actions | Read-only | Read-only | Đọc `workflow_run` |
| Contents | Read-only | Read-only (D-2026-12-01-06); **Read & write từ giai đoạn 3** (D-2026-12-12-13) | D6-2 đọc repo; D6-3 đẩy đúng một branch `ai/*` của run (không force, không `main`). Token chỉ cấp cho repo của project |
| Workflows | **No access** | **No access** | Không bao giờ để App sửa `.github/workflows` |
| Administration | **No access** | **No access** | Không sửa branch protection hay ruleset (CLAUDE.md §0) |
| Secrets | **No access** | **No access** | |
| Environments | **No access** | **No access** | |
| Mọi quyền khác (Organization, Account) | No access | No access | |

**Quy tắc:**
- Bắt đầu ở **giai đoạn 1**.
- Mỗi lần nâng một quyền lên "Read & write" phải có quyết định Owner ghi trong `DECISION_LOG.md`.
- Khi App đổi quyền, GitHub yêu cầu chủ cài đặt chấp nhận lại.

**Webhook event đăng ký (giai đoạn 1):** `Pull request`, `Pull request review`, `Issues`, `Issue comment`, `Check run`, `Check suite`, `Status`, `Workflow run`, `Push`, `Repository`.
- `installation` và `installation_repositories` luôn được gửi tới App.
- Danh sách này khớp allowlist trong P5-02. Event ngoài allowlist chỉ được ghi `ignored`.

## 3. Các bước Owner thực hiện

Tài liệu: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app

1. Vào *Settings → Developer settings → GitHub Apps → New GitHub App* trên tài khoản `residoken-wq`.
2. **GitHub App name:** tên riêng cho Control Center, ví dụ `aidevteam-control-center`. **Homepage URL:** `https://aicenter.conix.cloud`.
3. **Webhook:**
   - chọn **Active**;
   - **Webhook URL:** `https://aicenter.conix.cloud/api/webhooks/github`. Web proxy `/api/*` sang api, nên đường dẫn ở api là `POST /webhooks/github`. Cần xác minh khi deploy;
   - **Webhook secret:** chuỗi ngẫu nhiên ≥ 32 ký tự, ví dụ sinh bằng `openssl rand -hex 32`. **Chỉ** đưa vào secret manager của server làm `GITHUB_WEBHOOK_SECRET`. Không dán vào chat, issue hay repo;
   - giữ **SSL verification** bật.
4. **Permissions:** theo cột "Giai đoạn 1" ở mục 2. **Subscribe to events:** theo danh sách ở mục 2.
5. **Callback URL / "Request user authorization (OAuth) during installation":** **không** chọn. Đăng nhập người dùng đã có OAuth App riêng (ADR-005); App này chỉ dùng installation token.
6. **Where can this GitHub App be installed?:** **Only on this account**.
7. Tạo App, rồi **Generate a private key**.
   - File `.pem` chỉ đưa vào secret manager. Control Center chỉ lưu `secret_ref` (P1-07).
   - Xoá file tải về trên máy cá nhân sau khi đã lưu.
8. **Install App:** cài trên tài khoản `residoken-wq`, chọn **chỉ các repository cần thiết**. Lựa chọn "Only select repositories" khi cài cần kiểm tra trên UI (`UNVERIFIED`).
9. Gửi cho Claude các giá trị **không bí mật**, để ghi vào `ENVIRONMENT_INVENTORY.md`:
   - App ID;
   - tên App;
   - Installation ID;
   - danh sách repo đã cài.

## 4. Xác minh sau khi cài (acceptance P5-01: "installation verified by Owner")

| # | Kiểm tra | Cách làm | Trạng thái |
|---|---|---|---|
| 1 | Quyền đúng giai đoạn 1 | Owner chụp trang *Permissions* của App, đối chiếu mục 2 | Owner đã đối chiếu 01/12/2026 (OWNER CONFIRMED) |
| 2 | Chỉ cài trên repo đã chọn | Trang *Installed GitHub Apps → Configure* | Owner báo 01/12/2026: 5 repo đã chọn (OWNER CONFIRMED) |
| 3 | Webhook `ping` tới được và chữ ký đúng | Sau khi deploy P5-02 và bật `GITHUB_WEBHOOK_ENABLED`: tab *Advanced → Recent Deliveries* thấy `ping` → 202; bảng `github_webhook_deliveries` có 1 dòng | `CHƯA CHẠY` |
| 4 | Header target của webhook App | Ghi giá trị `X-GitHub-Hook-Installation-Target-Type/ID` của lần `ping`. Chỉ đặt `GITHUB_APP_ID` khi đã xác nhận Target-ID bằng App ID. Tài liệu GitHub không định nghĩa rõ giá trị này cho App (`UNVERIFIED`) | `CHƯA CHẠY` |
| 5 | Private key không nằm trong repo | `gitleaks` trên CI sạch; `.pem` không có trong lịch sử git | `CHƯA CHẠY` |

## 5. Rủi ro (R-31)

- **Lộ private key hoặc webhook secret.** Kẻ tấn công có thể giả danh App với các quyền đã cấp, hoặc gửi webhook giả.
- **Giảm thiểu:**
  - quyền tối thiểu theo giai đoạn; không có Workflows hay Administration;
  - App chỉ cài trên tài khoản này và repo đã chọn;
  - key chỉ nằm trong secret manager;
  - xoay key khi nghi lộ: GitHub cho phép tạo key mới rồi xoá key cũ;
  - P5-02 chống replay bằng dedupe delivery ID và hash body.
- **Liên quan R-11:** tài khoản Owner chưa bật 2FA. Ai chiếm được tài khoản Owner thì cũng chiếm được App.

## 6. Bật trên production: key và service `worker` (OPS-09)

`deploy/compose.yaml` có service `worker` (chạy `dist/worker-main.js`) và mount key GitHub App **chỉ đọc** vào `api` và `worker` tại `/run/secrets/github_app_private_key`. Khi chưa cấu hình, compose mount `/dev/null` và mọi vòng GitHub đều tắt.

Người vận hành làm trên VPS (Claude không làm; không dán nội dung key vào chat, issue hay repo):

1. Tạo file key rỗng đúng quyền (container chạy user `node`, uid 1000), rồi tự chép nội dung `.pem` tải từ GitHub vào:
   ```bash
   sudo install -o 1000 -g 1000 -m 600 /dev/null /etc/aidevteam/github-app.pem
   ```
2. `host.env`: `GITHUB_APP_PRIVATE_KEY_HOST_FILE=/etc/aidevteam/github-app.pem`.
3. `app.env`: `GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/github_app_private_key`, `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, rồi bật từng cờ cần dùng (`GITHUB_WEBHOOK_ENABLED` + `GITHUB_WEBHOOK_SECRET`, `GITHUB_SYNC_ENABLED`, `GITHUB_RECONCILE_ENABLED`, …) theo `.env.example`. Cờ nào bật mà thiếu biến bắt buộc thì `api`/`worker` dừng khi khởi động và log tên biến thiếu.
4. Deploy release có OPS-09 bằng quy trình thường (`deploy/release.sh`), sau đó kiểm tra `docker compose … ps` thấy `worker` ở trạng thái `running` và log `worker` không có lỗi cấu hình.

Ghi chú:
- Với mọi cờ tắt, `worker` chỉ xử lý run mock; không có run nào được xếp hàng khi `MOCK_WORKER_ENABLED=false`.
- `worker` mount cùng file mật khẩu SMTP với `notifier`; hai bên lấy hàng đợi outbox bằng `FOR UPDATE SKIP LOCKED` nên không gửi trùng.

## Installation theo org (MO-07, ADR-011)

Mỗi org gắn với một hoặc nhiều `installation_id` riêng trong bảng `org_github_installations` thông qua CLI quản trị:

```bash
node packages/db/dist/admin-cli.js github installation add <org_slug> <installation_id> <account_login> <github_user_id>
node packages/db/dist/admin-cli.js github installation revoke <installation_id> <github_user_id>
node packages/db/dist/admin-cli.js github installation list <org_slug>
```

- Actor `<github_user_id>` phải nằm trong `user_allowlist`. Mọi thao tác đều ghi `audit_events`.
- Biến môi trường `GITHUB_APP_INSTALLATION_ORG=<org_slug>`: chỉ khi đặt biến này, `GITHUB_APP_INSTALLATION_ID` cũ mới được dùng làm fallback cho đúng org có slug đó (bỏ trống → fail closed cho mọi org, trừ `release-approvals/approval-verify.service.ts` dùng installation toàn cục của platform).
