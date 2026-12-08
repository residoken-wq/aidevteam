# Release 0.4: Production runbook (train 08/12/2026, 14:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (CLAUDE.md §0, §2-1).
> SHA, image, digest lấy từ `RELEASE_MANIFEST.md` và `manifest.json` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
>
> Khác Release 0.3:
> - **Cài 3 file mới lên VPS:** `release.sh` (có bước gate + lưu bằng chứng), `collect-evidence.sh`, `compose.yaml` (thêm service `notifier`). `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh` **không đổi**.
> - `release.sh` mới **bắt buộc** chọn chế độ approval: 0.4 dùng `--manual-approval` (manifest §6).
> - 9 migration mới `0033`–`0041`, đều chỉ thêm (manifest §5). Không có điều kiện bảng rỗng như 0032.
> - Kiểm tay thêm 3 cờ mới, đặc biệt `SUPPORT_GATEWAY_ENABLED` phải tắt (Owner quyết định 08/12).
> - Sau rollback phải dừng `notifier` (G2).

## A. Chuẩn bị (trước 14:00, chưa cần approval)

- [ ] **A1. Lấy mã nguồn đúng commit.**
  ```bash
  rm -rf /tmp/aidevteam-src && git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src && git -C /tmp/aidevteam-src log --oneline -1
  ```
  Commit in ra phải là `2c96348`, hoặc mới hơn nhưng chỉ thêm tài liệu release (PR manifest này). Nếu khác, dừng và báo Claude.
- [ ] **A2. Lưu bản cũ rồi cài script và compose mới.**
  ```bash
  sudo cp -a /opt/aidevteam/compose.yaml /opt/aidevteam/compose.yaml.0.3
  sudo cp -a /opt/aidevteam/release.sh /opt/aidevteam/release.sh.0.3
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/release.sh
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/collect-evidence.sh
  sudo install -o root -g root -m 644 /tmp/aidevteam-src/deploy/compose.yaml /opt/aidevteam/compose.yaml
  ls -l /opt/aidevteam/{release,deploy,backup,smoke,collect-evidence}.sh /opt/aidevteam/compose.yaml
  grep -c 'notifier' /opt/aidevteam/compose.yaml
  ```
  - Phải thấy đủ 5 script và `compose.yaml`; lệnh `grep -c` in số ≥ 1.
  - **Không** cần sửa `host.env`. `SMTP_PASSWORD_HOST_FILE` để trống thì compose gắn `/dev/null`.
  - Cài `compose.yaml` mới **không** đổi container đang chạy; chỉ có hiệu lực ở bước deploy.
- [ ] **A3. Tạo file release-env** `/etc/aidevteam/release-0.4.env`. Chép từ file 0.3 rồi đổi 2 dòng image; **không** thêm khoá `GATE_*`/`MANIFEST_DIGEST`/`TARGET_SHA`/`PIPELINE_RUN_ID` (thêm một phần thì `release.sh` từ chối; thêm đủ thì bắt buộc gate tự động, chưa dùng được ở 0.4).
  ```bash
  sudo cp -a /etc/aidevteam/release-0.3.env /etc/aidevteam/release-0.4.env
  sudo sed -i \
    -e 's#^API_IMAGE=.*#API_IMAGE=ghcr.io/residoken-wq/aidevteam-api@sha256:fff0244412a2179d6fab18fa74ba4c8752357beca1a522712ce89a651af88469#' \
    -e 's#^WEB_IMAGE=.*#WEB_IMAGE=ghcr.io/residoken-wq/aidevteam-web@sha256:c3af543e4c018bf8f83940a78e4e1d99869e3a961040bef3dfcff76feedc0a64#' \
    /etc/aidevteam/release-0.4.env
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-0.4.env
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-0.4.env
  ```
  **Mong đợi:** 2 dòng image đúng digest trên; quyền `root:root 600`. Lệnh `grep` chỉ in dòng image, file này không chứa secret (mật khẩu DB chỉ ở `.pgpass`).
- [ ] **A4. Pull image trước.** Không đổi trạng thái đang chạy.
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:fff0244412a2179d6fab18fa74ba4c8752357beca1a522712ce89a651af88469
  sudo docker pull ghcr.io/residoken-wq/aidevteam-web@sha256:c3af543e4c018bf8f83940a78e4e1d99869e3a961040bef3dfcff76feedc0a64
  ```
- [ ] **A5. Kiểm tra `app.env` không bật cờ nào.** Lệnh chỉ in **tên** biến, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** `none set`. Nếu có dòng nào được in ra, dừng lại và báo Claude tên biến. 3 cờ cuối là mới; `release.sh` **chưa** tự kiểm 3 cờ này (manifest §10), nên bước này là chốt chặn duy nhất cho chúng.
- [ ] **A6. Migration đang ở 0032.** Chạy bằng user vận hành, dùng `.pgpass` như khi backup:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** migration cuối là `0032` (`release_approval_receipts`). Nếu đã có `0033` trở lên thì dừng, báo Claude. `release.sh` bước 5 cũng in `migrate status` trước và sau.
- [ ] **A7. Dry-run `release.sh`.** Dùng URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.4.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<PR manifest>#issuecomment-1" --manual-approval --dry-run
  ```
  **Mong đợi:**
  - lần lượt `==> [1/8]` … `[8/8]`, có `==> [2b] Deploy gate` với dòng `MANUAL APPROVAL MODE: gate not run (policy phase 1)`;
  - `DRY-RUN: skip backup.sh`, `DRY-RUN: skip migrate status/up`;
  - `deploy.sh --dry-run` in lệnh `docker compose … pull/up`;
  - exit 0, không có `ERROR`/`die`. Dry-run không tạo thư mục bằng chứng; lần chạy thật (C1) mới in `Evidence saved: …`.

  Lỗi ở bước 1 (`release-env must be owned by root`, `invalid line`, `unknown key`, `gate keys missing`, `partial gate configuration`) thì sửa A3 rồi chạy lại. Gửi Claude dòng lỗi nếu không rõ.

## B. Owner duyệt (gần 14:00)

- [ ] **B0.** Đọc manifest §6.1 (thay đổi rủi ro cao). Nếu không đồng ý mục nào, **không** làm B1; báo Claude.
- [ ] **B1.** Comment trên PR manifest Release 0.4, **đúng một dòng**, không sửa sau khi gửi:
  ```
  /approve-production sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc
  ```
  - Approval có hiệu lực **120 phút** từ lúc comment, nên comment ngay trước bước C.
  - Comment bị sửa thì không hợp lệ; khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả ID `228839459`, digest khớp, thời điểm comment, comment chưa sửa. Người vận hành lấy link comment (nút `…` → "Copy link", dạng `…/pull/<N>#issuecomment-<ID>`).

## C. Release (một lệnh)

- [ ] **C1.** Chạy lệnh A7, **bỏ** `--dry-run`, thay URL giả bằng link comment B2, thêm `--skip-public-smoke`:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.4.env --approval-ref "<link comment /approve-production>" --manual-approval --skip-public-smoke
  ```
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó bị timeout (đã gặp ở 0.2). Domain được kiểm ở E1.
  - **Mong đợi:** exit 0; khối tóm tắt cuối có backup (`file=… sha256=…`), migration `0033_release_trains` … `0041_support_tickets`, `result=OK`, smoke PASS.

Nếu lỗi:

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–4 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 5 (migrate) | Bản 0.3 vẫn chạy. Một phần migration có thể đã áp; DB mới hơn image vẫn được chấp nhận | Dừng, gửi Claude output bước 5. **Không** chạy `migrate down` |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về 0.3 | Làm G2 (dừng `notifier`), gửi Claude dòng cuối `/opt/aidevteam/deploy.log` |
| 7 (smoke fail) | Bản 0.4 đang chạy, script **không** tự rollback | Xem mục G rồi quyết định |

Mọi trường hợp lỗi: chạy `sudo /opt/aidevteam/collect-evidence.sh` để giữ bằng chứng (chỉ đọc, không đọc `app.env`/`.pgpass`).

## D. Kiểm tra sau deploy (trên VPS)

- [ ] **D1. Container và policy.**
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api 2>&1 | grep -E 'policy_' | tail -3
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=20 notifier 2>&1 | grep -E 'notifier' | tail -3
  ```
  **Mong đợi:** 3 service `api`, `web`, `notifier` đều `running` (không `restarting`); `policy_loaded version=1.0.2`; `notifier idle: email disabled`.
- [ ] **D2. Header bảo mật của api (FIX-03).**
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
  **Mong đợi:** `200` và đủ 5 header.
- [ ] **D3. Gateway tắt.**
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/support/embed/frame-policy
  ```
  **Mong đợi:** `404`. Khác `404` thì dừng UAT, báo Claude.

## E. Sau deploy (UAT)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, không đăng nhập):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
  **Mong đợi:** `200` hoặc redirect về `/login` cùng domain, đủ HSTS, `X-Content-Type-Options`, CSP.
- [ ] **E2. UAT trên production** tại `https://aicenter.conix.cloud`, chỉ dùng dữ liệu giả `Test …`. Các mục **chặn**:
  1. Đăng nhập GitHub, vào dashboard; dữ liệu cũ còn nguyên. Đăng xuất rồi đăng nhập lại được.
  2. Một project → Kanban → một task, không lỗi.
  3. `/approvals`: hiện các hàng đợi train, hotfix, hạn approval (có thể trống). **Không** có nút duyệt (O-07). `/inbox` mở được.
  4. `/support`: có banner "Gateway hỗ trợ đang tắt mặc định (SUPPORT_GATEWAY_ENABLED)", không lỗi. Trang KB/ticket mở được bằng `org_admin`.
  5. `/audit` và `/releases/calendar` mở được; xuất biên nhận JSON tải về được, không chứa secret.
  6. `/agents/monitor`, `/metrics`, `/usage`, `/portfolio` mở được (trống cũng được), không lỗi 500.
  7. Thử trên điện thoại hoặc thu nhỏ cửa sổ: menu drawer mở/đóng được (UX-01).

  Mục không chặn và ca âm chi tiết: `docs/releases/next/UAT_CHECKLIST.md` (bỏ qua U4-4, U4-5 vì gateway tắt; "staging" trong file đó đọc là production, theo D-2026-12-02-03).
- [ ] **E3. Ký UAT.** Comment `/approve-uat sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc` trên PR manifest. Nếu mục 1, 2 hoặc 3 của E2 fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

Gửi Claude **khối tóm tắt** `release.sh` in ở bước 8 cùng kết quả D1–D3, E1, E2. Khối tóm tắt không chứa secret. Claude soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md` (`pnpm release:report`). **Không** gửi nội dung `app.env`.

## G. Rollback

- [ ] **G1.** Quay image về 0.3:
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
- [ ] **G2.** Dừng `notifier` (image 0.3 không có `notifier-main.js`, sẽ restart liên tục):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop notifier
  ```
- Schema giữ ở 0041 (an toàn, manifest §5). **Không** chạy `migrate down`.
- Không cần khôi phục `compose.yaml.0.3` ngay; giữ để Owner quyết định. Nếu khôi phục thì `deploy.sh` lần sau sẽ xoá `notifier` (`--remove-orphans`).
- Nếu lỗi dữ liệu: khôi phục file backup bước C1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định.
