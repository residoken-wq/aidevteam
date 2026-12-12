# Release `<VERSION>`: Production runbook (train `<YYYY-MM-DD>`, khung `<HH:MM>`)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (`CLAUDE.md` §0, §2-1).
> Thay mọi placeholder `<...>` từ `docs/releases/<VERSION>/RELEASE_MANIFEST.md` và `docs/releases/<VERSION>/manifest.json`. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
>
> **Mẫu cho Release Policy v1.0.3:** khung train `09:00` hoặc `14:00` (`Asia/Ho_Chi_Minh`), tối đa 1 lô/khung và 2 lô/ngày/project; deploy được sớm hơn mốc tối đa 15 phút (`docs/operations/RELEASE_POLICY.md`). Thay `<HH:MM>` bằng khung đã chọn.
>
> Quy tắc sao chép từ bài học Release 0.4 (`docs/releases/0.4/POST_RELEASE_REPORT.md` §7):
> - **Mỗi khối mã chỉ chứa đúng một lệnh** (tránh mất dòng cuối khi dán nhiều dòng vào terminal).
> - Sau khi cài script/compose mới, **bắt buộc đối chiếu checksum (`sha256sum`)**.
> - **Đăng ký `manifest.json` vào bảng `release_manifests` (`conix/aidevteam`) trước khi Owner comment `/approve-production`**.
> - Owner comment `/approve-production <MANIFEST_DIGEST>` **trong vòng 120 phút trước bước C1** (hết TTL 120 phút thì phải comment lại).
> - Mọi lệnh `docker compose` phải truyền đủ `--env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env`.
> - Nếu rollback về image cũ không có `dist/notifier-main.js`, dừng `notifier` ở bước G2; **không** chạy `migrate down`.

## A. Chuẩn bị (trước giờ train, chưa cần approval)

- [ ] **A1. Lấy mã nguồn đúng commit `<TARGET_SHA_SHORT>`.**

  Xoá bản clone cũ (nếu có):
  ```bash
  rm -rf /tmp/aidevteam-src
  ```
  Clone nhánh `main`:
  ```bash
  git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src
  ```
  Kiểm tra commit vừa clone:
  ```bash
  git -C /tmp/aidevteam-src log --oneline -1
  ```
  Commit in ra phải là `<TARGET_SHA_SHORT>` (hoặc mới hơn nếu chỉ thêm hồ sơ release trên PR manifest). Nếu khác, dừng và báo Claude.

- [ ] **A2. Lưu bản cũ, cài script/compose mới (nếu thay đổi) và kiểm tra checksum.**

  Lưu bản `compose.yaml` hiện tại:
  ```bash
  sudo cp -a /opt/aidevteam/compose.yaml /opt/aidevteam/compose.yaml.<PREV_VERSION>
  ```
  Lưu bản `release.sh` hiện tại:
  ```bash
  sudo cp -a /opt/aidevteam/release.sh /opt/aidevteam/release.sh.<PREV_VERSION>
  ```
  Cài `release.sh`:
  ```bash
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/release.sh
  ```
  Cài `collect-evidence.sh`:
  ```bash
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/collect-evidence.sh
  ```
  Cài `compose.yaml`:
  ```bash
  sudo install -o root -g root -m 644 /tmp/aidevteam-src/deploy/compose.yaml /opt/aidevteam/compose.yaml
  ```
  Kiểm tra checksum SHA-256 giữa `/opt/aidevteam/` và `/tmp/aidevteam-src/deploy/`:
  ```bash
  sha256sum /opt/aidevteam/release.sh /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/collect-evidence.sh /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/compose.yaml /tmp/aidevteam-src/deploy/compose.yaml
  ```
  Kiểm tra danh sách file và quyền trên `/opt/aidevteam/`:
  ```bash
  ls -l /opt/aidevteam/{release,deploy,backup,smoke,collect-evidence}.sh /opt/aidevteam/compose.yaml
  ```
  - Checksum từng cặp file cài và file nguồn trong `/tmp/aidevteam-src/deploy/` phải **trùng khớp hoàn toàn**.
  - **Không** sửa `host.env` nếu không có yêu cầu mới; khi `SMTP_PASSWORD_HOST_FILE` để trống, compose gắn `/dev/null`.

- [ ] **A3. Tạo file release-env `/etc/aidevteam/release-<VERSION>.env`.**

  Chép từ file bản trước `/etc/aidevteam/release-<PREV_VERSION>.env`:
  ```bash
  sudo cp -a /etc/aidevteam/release-<PREV_VERSION>.env /etc/aidevteam/release-<VERSION>.env
  ```
  Cập nhật `API_IMAGE` và `WEB_IMAGE` theo digest mới (nếu dùng chế độ gate tự động P6-08, bổ sung đủ 5 khoá `GATE_ORG`, `GATE_PROJECT`, `MANIFEST_DIGEST`, `TARGET_SHA`, `PIPELINE_RUN_ID`; nếu chạy `--manual-approval`, **không** thêm từng phần các khoá gate):
  ```bash
  sudo sed -i -e 's#^API_IMAGE=.*#API_IMAGE=<API_IMAGE>#' -e 's#^WEB_IMAGE=.*#WEB_IMAGE=<WEB_IMAGE>#' /etc/aidevteam/release-<VERSION>.env
  ```
  Kiểm tra lại các dòng image (không chứa secret):
  ```bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-<VERSION>.env
  ```
  Kiểm tra quyền sở hữu và mode `root:root 600`:
  ```bash
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-<VERSION>.env
  ```

- [ ] **A4. Pull image trước theo digest (không đổi trạng thái đang chạy).**

  Pull image API:
  ```bash
  sudo docker pull <API_IMAGE>
  ```
  Pull image Web:
  ```bash
  sudo docker pull <WEB_IMAGE>
  ```

- [ ] **A5. Kiểm tra cờ tính năng trong `/etc/aidevteam/app.env`.** Lệnh chỉ in **tên** biến đang bật `=true`, không in giá trị secret:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|SUPPORT_RETENTION_ENABLED|WORKER_API_ENABLED|WORKER_API_CODING_ENABLED|WORKER_API_PUBLISH_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** khớp cấu hình Owner đã chốt cho release (mặc định tắt hết → `none set`). Nếu có cờ lạ bật ngoài ý muốn, dừng và báo Claude tên biến.

- [ ] **A6. Kiểm tra migration đang ở `<PREV_MIGRATION>`.**
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** migration cuối là `<PREV_MIGRATION>`. Nếu khác, dừng và báo Claude.

- [ ] **A7. Dry-run `release.sh`.** Dùng URL approval đúng định dạng trong ngoặc kép (chọn `--manual-approval` nếu chưa bật gate tự động, hoặc bỏ `--manual-approval` khi đã cấu hình đủ 5 khoá gate trong `release-<VERSION>.env`):
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-<VERSION>.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<PR_MANIFEST>#issuecomment-1" --manual-approval --dry-run
  ```
  **Mong đợi:** đủ các bước `==> [1/8]` … `[8/8]`, exit `0`, không có `ERROR`/`die`, không tạo thư mục bằng chứng.

- [ ] **A8. Đăng ký `manifest.json` vào bảng `release_manifests` TRƯỚC khi Owner comment duyệt.** (Project production là `conix/aidevteam`, GitHub user ID người thực hiện phải nằm trong allowlist):
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env -v /tmp/aidevteam-src/docs/releases/<VERSION>/manifest.json:/tmp/manifest.json:ro <API_IMAGE> node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam /tmp/manifest.json <OPERATOR_GITHUB_USER_ID>
  ```
  **Mong đợi:** in `digest=<MANIFEST_DIGEST> target_sha=<TARGET_SHA> created` (khớp tuyệt đối `manifest.json` và `RELEASE_MANIFEST.md` §1/§8). Nếu chạy theo luồng release train + gate tự động, mở/gắn manifest vào train của ngày **đúng khung `<HH:MM>`** trước bước B1 (policy 1.0.3 có 2 khung nên `--window <HH:MM>` bắt buộc):
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env <API_IMAGE> node node_modules/@aidevteam/db/dist/admin-cli.js release train open conix aidevteam <OPERATOR_GITHUB_USER_ID> --window <HH:MM>
  ```
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env <API_IMAGE> node node_modules/@aidevteam/db/dist/admin-cli.js release train attach conix aidevteam <YYYY-MM-DD> <MANIFEST_DIGEST> <OPERATOR_GITHUB_USER_ID> --window <HH:MM>
  ```

## B. Owner duyệt (trong vòng 120 phút trước bước C1)

- [ ] **B0.** Owner đọc `RELEASE_MANIFEST.md` §6.1 (thay đổi rủi ro cao, nếu có). Nếu không đồng ý mục nào, **không** làm B1; báo Claude.
- [ ] **B1.** Owner comment trên PR manifest Release `<VERSION>`, **đúng một dòng**, **không sửa sau khi gửi**, và **chỉ gửi trong vòng 120 phút trước thời điểm chạy bước C1** (tránh hết TTL 120 phút):
  ```text
  /approve-production <MANIFEST_DIGEST>
  ```
- [ ] **B2.** Claude đối chiếu qua GitHub API (author ID `228839459`, digest khớp `<MANIFEST_DIGEST>`, `created_at == updated_at`, còn trong TTL 120 phút) và lập bản ghi production `APPROVAL_RECORD.md` trước bước C1. Người vận hành copy link comment (`…/pull/<PR_MANIFEST>#issuecomment-<ID>`).

## C. Release (một lệnh, không sớm hơn `<HH:MM>` − 15 phút)

- [ ] **C1.** Chạy `release.sh` thật (bỏ `--dry-run`, thay URL approval thật từ B2; bỏ `--manual-approval` nếu dùng gate tự động):
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-<VERSION>.env --approval-ref "<APPROVAL_COMMENT_URL>" --manual-approval --skip-public-smoke
  ```
  - Khi dùng gate tự động, `admin release gate` từ chối deploy sớm hơn `<HH:MM>` − 15 phút (`deploy_before_train_window`).
  - Dùng `--skip-public-smoke` khi VPS gặp hairpin timeout tới domain công khai; domain sẽ được kiểm tra từ ngoài VPS ở bước E1.
  - **Mong đợi:** exit `0`; khối tóm tắt cuối có `backup_file=…`, `backup_sha256=…`, `migrations_run=…`, `deploy_log_last: … result=OK`, `smoke_result: PASS …`, và `Evidence saved: /opt/aidevteam/evidence/<UTC>`.
  - Terminal hay cắt mất đầu khối tóm tắt khi dán. Gửi Claude bản đầy đủ bằng lệnh dưới, thay `<UTC>` bằng tên thư mục in ở dòng `Evidence saved:` (file này không chứa secret):
    ```bash
    sudo cat /opt/aidevteam/evidence/<UTC>/summary.txt
    ```

Nếu có lỗi ở bất kỳ bước nào, giữ nguyên trạng thái và gom bằng chứng ngay (chỉ đọc, không đọc `app.env`/`.pgpass`):
```bash
sudo /opt/aidevteam/collect-evidence.sh
```

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–4 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 5 (migrate) | Bản cũ vẫn chạy | Dừng, gửi Claude output bước 5. **Không** chạy `migrate down` |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về bản trước | Nếu quay về image chưa có `notifier`, làm G2; gửi Claude dòng cuối `/opt/aidevteam/deploy.log` |
| 7 (smoke fail) | Bản mới đang chạy, script **không** tự rollback | Xem mục G rồi Owner quyết định |

## D. Kiểm tra sau deploy (trên VPS)

- [ ] **D1. Container, policy và `notifier`.**

  Kiểm tra trạng thái các service:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  ```
  Kiểm tra log policy của `api`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api 2>&1 | grep -E 'policy_' | tail -3
  ```
  Kiểm tra log khởi động của `notifier`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=20 notifier 2>&1 | grep -E 'notifier' | tail -3
  ```
  Kiểm tra log khởi động của `worker` (OPS-09):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 worker 2>&1 | grep -E 'worker started|loop started|error' | tail -5
  ```
  **Mong đợi:** `api`, `web`, `notifier`, `worker` đều `running`; `policy_loaded version=<POLICY_VERSION>`; `notifier idle: email disabled` (hoặc `notifier started` nếu bật email); `worker started: …`, và chỉ có dòng `loop started` cho cờ đã bật. Worker chạy `MockRunner`: run kết thúc `SUCCESS` với tóm tắt `mock run`, không phải code chạy thật.

- [ ] **D2. Header bảo mật của `api` (FIX-03).**
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
  **Mong đợi:** `200` và đủ 5 header bảo mật.

- [ ] **D3. Kiểm tra trạng thái Support Gateway (nếu `SUPPORT_GATEWAY_ENABLED=false`).**
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/support/embed/frame-policy
  ```
  **Mong đợi:** `404` khi gateway tắt (nếu bật gateway thì kiểm theo checklist riêng của release).

## E. Sau deploy (UAT)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, không đăng nhập):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
  **Mong đợi:** `200` hoặc redirect về `/login` cùng domain, đủ HSTS, `X-Content-Type-Options`, CSP.
  Trên Windows PowerShell (không có `grep`):
  ```powershell
  curl.exe -sSI https://aicenter.conix.cloud/ | Select-String -Pattern '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```

- [ ] **E2. UAT trên production** tại `https://aicenter.conix.cloud`, chỉ dùng dữ liệu giả `Test …` (chi tiết mục kiểm theo `docs/releases/next/UAT_CHECKLIST.md` và phạm vi `RELEASE_MANIFEST.md`).

- [ ] **E3. Ký UAT.** Nếu các mục chặn ở E2 đều đạt, Owner comment một dòng không sửa trên PR manifest:
  ```text
  /approve-uat <MANIFEST_DIGEST>
  ```
  Nếu mục chặn fail → thực hiện rollback mục G thay vì ký UAT.

## F. Ghi nhận

Gửi Claude **khối tóm tắt** `release.sh` in ở bước C1 cùng kết quả D1–D3, E1, E2 (**không** gửi nội dung `app.env`). Claude chạy `pnpm release:report --manifest docs/releases/<VERSION>/manifest.json ...` để soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md`.

## G. Rollback

- [ ] **G1. Quay image về `<PREV_VERSION>` (`<PREV_SHA_SHORT>`).**
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```

- [ ] **G2. Dừng `notifier` nếu image bản trước chưa có `dist/notifier-main.js`** (tránh container `notifier` restart liên tục):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop notifier
  ```
- [ ] **G3. Dừng `worker`** khi Owner không muốn worker chạy, hoặc worker restart liên tục (api/web không bị ảnh hưởng):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop worker
  ```
- **Không** chạy `migrate down` trên production. Nếu dữ liệu bị hỏng, tạo DB mới rỗng và khôi phục file backup bước C1 bằng `/opt/aidevteam/restore.sh --file <BACKUP_FILE> --target-db <EMPTY_DB> --yes` sau khi Owner phê duyệt.
