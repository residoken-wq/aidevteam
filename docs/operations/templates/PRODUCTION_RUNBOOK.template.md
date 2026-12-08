# Release <X.Y>: Production runbook (train <YYYY-MM-DD>, <HH:MM>)

> **Mẫu dùng cho Release Policy v1.0.3** (`09:00` / `14:00` `Asia/Ho_Chi_Minh`, tối đa 2 lô/ngày/project, deploy sớm tối đa 15 phút).
> Người thao tác: Owner/người vận hành, trên VPS. Claude **không** deploy và không thao tác trên production (CLAUDE.md §0, §2-1).
> SHA, image, digest (`json_canonical_sha256`) lấy từ `RELEASE_MANIFEST.md` và `manifest.json` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.

## A. Chuẩn bị (trước khung giờ train `<HH:MM>` — `09:00` hoặc `14:00`)

- [ ] **A1. Lấy mã nguồn đúng commit.**
  ```bash
  rm -rf /tmp/aidevteam-src && git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src && git -C /tmp/aidevteam-src log --oneline -1
  ```
  Commit in ra phải khớp `<target_sha>` hoặc commit tài liệu PR manifest của bản `<X.Y>`. Nếu khác, dừng và báo Claude.
- [ ] **A2. Tạo file release-env** `/etc/aidevteam/release-<X.Y>.env` từ bản `<PREV_X.Y>` và cập nhật `API_IMAGE`, `WEB_IMAGE` đúng `@sha256:...` trong `manifest.json`.
  - Nếu dùng `--manual-approval`: **không** thêm các khoá `GATE_*`/`MANIFEST_DIGEST`/`TARGET_SHA`/`PIPELINE_RUN_ID`.
  - Nếu dùng gate tự động (bỏ `--manual-approval`): khai báo đủ các khoá gate theo `deploy/release.sh` và thực hiện bước **A2b** bên dưới.
  ```bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-<X.Y>.env
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-<X.Y>.env
  ```
- [ ] **A2b. (Chỉ khi dùng gate tự động) Đăng ký manifest & mở/gắn release train theo khung `<HH:MM>` (`09:00` hoặc `14:00`).**
  - Đăng ký `manifest.json` vào `release_manifests` **trước** khi Owner comment `/approve-*` (`manifest_registered_before_approval: true`):
    ```bash
    pnpm --filter @aidevteam/db admin release manifest create <org_slug> <project_slug> <path/to/manifest.json> <owner_github_user_id>
    ```
  - Mở train đúng khung `<HH:MM>` (`--window` bắt buộc với policy 1.0.3 có 2 khung `09:00`, `14:00`) và gắn manifest vào đúng khung:
    ```bash
    pnpm --filter @aidevteam/db admin release train open <org_slug> <project_slug> <owner_github_user_id> --window <HH:MM>
    pnpm --filter @aidevteam/db admin release train attach <org_slug> <project_slug> <YYYY-MM-DD> <manifest_digest> <owner_github_user_id> --window <HH:MM>
    ```
- [ ] **A3. Pull image trước.**
  ```bash
  sudo docker pull <API_IMAGE>
  sudo docker pull <WEB_IMAGE>
  ```
- [ ] **A4. Kiểm tra cờ trong `app.env`.** Lệnh chỉ in **tên** biến, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  - Nếu bật `RELEASE_APPROVAL_VERIFY_ENABLED=true`, bắt buộc `NOTIFICATION_EMAIL_ENABLED=true` và cấu hình SMTP hợp lệ.
- [ ] **A5. Dry-run `release.sh`.**
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-<X.Y>.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<PR_N>#issuecomment-1" [--manual-approval] --dry-run
  ```

## B. Owner duyệt (từ mốc `<HH:MM> − 15 phút` trở đi, hiệu lực 120 phút)

- [ ] **B0.** Đọc manifest §6.1 (thay đổi rủi ro cao). Nếu không đồng ý mục nào, **không** làm B1; báo Claude.
- [ ] **B1.** Đảm bảo `manifest.json` đã đăng ký trong `release_manifests` (A2b nếu dùng gate tự động). Comment trên PR manifest, **đúng một dòng**, không sửa sau khi gửi:
  ```text
  /approve-production <release_manifest_digest>
  ```
  - `<release_manifest_digest>` là `json_canonical_sha256` (`sha256:<64 hex>`).
  - Approval có hiệu lực **120 phút** từ lúc comment; comment bị sửa là không hợp lệ.
- [ ] **B2.** Lấy link comment (`…/pull/<N>#issuecomment-<ID>`) và kiểm tra đối chiếu ID người duyệt (`228839459`).

## C. Release (không sớm hơn `<HH:MM> − 15 phút` khi qua gate 1.0.3)

- [ ] **C1.** Chạy `release.sh` (bỏ `--dry-run`, dùng link comment B2):
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-<X.Y>.env --approval-ref "<link comment /approve-production>" [--manual-approval] --skip-public-smoke
  ```
  - Khi dùng gate tự động, `admin release gate` chặn deploy sớm hơn `<HH:MM> − 15 phút` (`deploy_before_train_window`).
  - **Mong đợi:** exit 0, backup + migration + deploy + smoke PASS.
  - Mọi trường hợp lỗi: chạy `sudo /opt/aidevteam/collect-evidence.sh` **trước** khi khôi phục; **không** chạy `migrate down`.

## D. Kiểm tra sau deploy (trên VPS)

- [ ] **D1. Container và policy.**
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api 2>&1 | grep -E 'policy_' | tail -3
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=20 notifier 2>&1 | grep -E 'notifier' | tail -3
  ```
  **Mong đợi:** `api`, `web`, `notifier` đều `running`; `policy_loaded version=1.0.3`.
- [ ] **D2. Header bảo mật của api.**
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
  **Mong đợi:** `200` và đủ 5 header.
- [ ] **D3. Kiểm tra gateway theo cấu hình `SUPPORT_GATEWAY_ENABLED`.**

## E. Sau deploy (UAT trên production)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, kiểm tra `200`/redirect `/login` và HSTS/CSP).
- [ ] **E2. UAT trên production** với dữ liệu giả `Test …` (theo `docs/releases/next/UAT_CHECKLIST.md`).
- [ ] **E3. Ký UAT.** Nếu E2 đạt, comment `/approve-uat <release_manifest_digest>` trên PR manifest. Nếu fail hạng mục chặn thì rollback (mục G).

## F. Ghi nhận

- Gửi khối tóm tắt `release.sh` (không chứa secret) và kết quả D1–E3 để lập `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md` (`pnpm release:report`).

## G. Rollback

- [ ] **G1.** Rollback container về `<PREV_X.Y>`:
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
- **Không** chạy `migrate down` trên production. Nếu lỗi dữ liệu, restore vào DB mới rỗng bằng `deploy/restore.sh`.
