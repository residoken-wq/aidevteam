# Release 0.5: Production runbook (train 12/12/2026, khung 14:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (`CLAUDE.md` §0, §2-1).
> SHA, image và digest lấy từ `RELEASE_MANIFEST.md` và `manifest.json` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
> Soạn từ `docs/operations/templates/PRODUCTION_RUNBOOK.template.md` (policy 1.0.3). **Mỗi khối mã chỉ chứa một lệnh.**
>
> Khác Release 0.4:
> - **Cài lại 3 file lên VPS:** `compose.yaml` (thêm service `worker`, mount key GitHub App), `release.sh` (kiểm thêm 3 cờ), `collect-evidence.sh` (không đổi, cài lại để checksum khớp). `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh` **không đổi**.
> - **Service `worker` mới, chạy mock runner.** Worker nhận mọi run `QUEUED` và kết thúc `SUCCESS` với tóm tắt `mock run`. A9 đếm run đang chờ; D1 kiểm worker; G3 dừng worker nếu Owner muốn.
> - 2 migration mới `0042`, `0043` (manifest §5).
> - **Đăng ký manifest trước khi Owner duyệt** (A8, bài học S-2 của 0.4).
> - Policy 1.0.3: deploy không sớm hơn **13:45**.

## A. Chuẩn bị (trước 13:45, chưa cần approval)

- [ ] **A1. Lấy mã nguồn đúng commit `f51c5de`.**

  Xoá bản clone cũ:
  ```bash
  rm -rf /tmp/aidevteam-src
  ```
  Clone nhánh `main`:
  ```bash
  git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src
  ```
  Kiểm tra commit:
  ```bash
  git -C /tmp/aidevteam-src log --oneline -1
  ```
  Commit in ra phải là `f51c5de`, hoặc mới hơn nhưng chỉ thêm tài liệu release (PR manifest này). Nếu khác, dừng và báo Claude.

- [ ] **A2. Lưu bản cũ, cài script và compose mới, đối chiếu checksum.**

  Lưu `compose.yaml` 0.4:
  ```bash
  sudo cp -a /opt/aidevteam/compose.yaml /opt/aidevteam/compose.yaml.0.4
  ```
  Lưu `release.sh` 0.4:
  ```bash
  sudo cp -a /opt/aidevteam/release.sh /opt/aidevteam/release.sh.0.4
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
  Đối chiếu checksum:
  ```bash
  sha256sum /opt/aidevteam/release.sh /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/collect-evidence.sh /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/compose.yaml /tmp/aidevteam-src/deploy/compose.yaml
  ```
  Kiểm tra compose mới có `worker`:
  ```bash
  grep -c 'worker-main.js' /opt/aidevteam/compose.yaml
  ```
  - Từng cặp checksum phải **trùng khớp**; lệnh `grep -c` in `1`.
  - **Không** cần sửa `host.env`. `GITHUB_APP_PRIVATE_KEY_HOST_FILE` không có hoặc để trống thì compose gắn `/dev/null`.
  - Cài `compose.yaml` mới **không** đổi container đang chạy; chỉ có hiệu lực ở bước C1.

- [ ] **A3. Tạo file release-env `/etc/aidevteam/release-0.5.env`.** Chép từ file 0.4, đổi 2 dòng image, **không** thêm khoá gate (chạy `--manual-approval`).

  Chép file:
  ```bash
  sudo cp -a /etc/aidevteam/release-0.4.env /etc/aidevteam/release-0.5.env
  ```
  Đổi image:
  ```bash
  sudo sed -i -e 's#^API_IMAGE=.*#API_IMAGE=ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6#' -e 's#^WEB_IMAGE=.*#WEB_IMAGE=ghcr.io/residoken-wq/aidevteam-web@sha256:681e05db4b30b31bae77e14db1873f2c0981a3c4619bde25ca4bbf790fde486a#' /etc/aidevteam/release-0.5.env
  ```
  Kiểm tra dòng image (file không chứa secret):
  ```bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-0.5.env
  ```
  Kiểm tra quyền:
  ```bash
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-0.5.env
  ```
  **Mong đợi:** 2 dòng image đúng digest trên; quyền `root:root 600`.

- [ ] **A4. Pull image trước.** Không đổi trạng thái đang chạy.

  Pull image api:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6
  ```
  Pull image web:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-web@sha256:681e05db4b30b31bae77e14db1873f2c0981a3c4619bde25ca4bbf790fde486a
  ```

- [ ] **A5. Kiểm tra cờ trong `app.env`.** Lệnh chỉ in **tên** biến đang bật, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** `none set`. Nếu có dòng nào in ra, dừng và báo Claude tên biến. Từ 0.5, `release.sh` cũng tự kiểm đủ 12 cờ này.

- [ ] **A6. Migration đang ở 0041.** Chạy bằng user vận hành, dùng `.pgpass` như khi backup:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** migration cuối là `0041` (`support_tickets`). Nếu đã có `0042` trở lên thì dừng, báo Claude.

- [ ] **A7. Dry-run `release.sh`.** URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.5.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<PR manifest>#issuecomment-1" --manual-approval --dry-run
  ```
  **Mong đợi:**
  - đủ `==> [1/8]` … `[8/8]`, có dòng `MANUAL APPROVAL MODE: gate not run (policy phase 1)`;
  - `DRY-RUN: skip backup.sh`, `DRY-RUN: skip migrate status/up`;
  - exit 0, không có `ERROR`/`die`.

  Lỗi ở bước 1 (`release-env must be owned by root`, `invalid line`, `unknown key`, `gate keys missing`, `partial gate configuration`) thì sửa A3 rồi chạy lại.

- [ ] **A8. Đăng ký `manifest.json` vào `release_manifests` (project `conix/aidevteam`) TRƯỚC khi Owner comment.** Dùng image api **0.5**, vì migration 0042 chưa chạy nhưng lệnh này chỉ ghi bảng `release_manifests` đã có từ 0.4. `228839459` là GitHub user ID của Owner (có trong allowlist):
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env -v /tmp/aidevteam-src/docs/releases/0.5/manifest.json:/tmp/manifest.json:ro ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6 node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam /tmp/manifest.json 228839459
  ```
  **Mong đợi:** in `digest=sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f target_sha=f51c5dece5eb3e1ab72b2224d718a10b825f4eb2 created`. Digest khác thì dừng, báo Claude.

  > Không mở release train bằng CLI cho 0.5. Lệnh `train open --window` cần cột `train_window` của migration 0042, mà 0042 chỉ chạy ở C1. Chế độ `--manual-approval` không dùng train trong DB. Lô 14:00 ngày 12/12 được ghi trong `APPROVAL_RECORD.md`.

- [ ] **A9. Đếm run đang chờ (chỉ đọc).** Sau deploy, `worker` sẽ chạy mock cho mọi run này:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT status, count(*) FROM agent_runs WHERE status IN ('QUEUED','RUNNING') GROUP BY status;"
  ```
  **Mong đợi:** ghi lại số lượng (có thể trống). Gửi Claude con số này, **không** gửi nội dung run. Nếu Owner không muốn các run cũ bị chạy mock, báo Claude trước B1.

## B. Owner duyệt (trong vòng 120 phút trước C1)

- [ ] **B0.** Owner đọc `RELEASE_MANIFEST.md` §6.1 (thay đổi rủi ro cao, nhất là service `worker` chạy mock). Không đồng ý mục nào thì **không** làm B1; báo Claude.
- [ ] **B1.** Owner comment trên PR manifest Release 0.5, **đúng một dòng**, **không sửa sau khi gửi**:
  ```text
  /approve-production sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f
  ```
  Approval có hiệu lực **120 phút** từ lúc comment. Comment bị sửa thì không hợp lệ; khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả ID `228839459`, digest khớp, comment chưa sửa, còn trong TTL. Người vận hành lấy link comment (nút `…` → "Copy link", dạng `…/pull/<N>#issuecomment-<ID>`).

## C. Release (một lệnh, không sớm hơn 13:45)

- [ ] **C1.** Chạy lệnh A7, **bỏ** `--dry-run`, thay URL giả bằng link comment B2, thêm `--skip-public-smoke`:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.5.env --approval-ref "<link comment /approve-production>" --manual-approval --skip-public-smoke
  ```
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó bị timeout. Domain được kiểm ở E1.
  - **Mong đợi:** exit 0. Khối tóm tắt cuối có:
    - backup (`file=… sha256=…`);
    - migration `0042_release_train_windows`, `0043_support_ticket_task_links`;
    - `result=OK`, smoke PASS;
    - `Evidence saved: …`.

Lỗi ở bất kỳ bước nào: giữ nguyên trạng thái, rồi gom bằng chứng (chỉ đọc, không đọc `app.env`/`.pgpass`):
```bash
sudo /opt/aidevteam/collect-evidence.sh
```

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–4 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 5 (migrate) | Bản 0.4 vẫn chạy. Một phần migration có thể đã áp; DB mới hơn image vẫn được chấp nhận | Dừng, gửi Claude output bước 5. **Không** chạy `migrate down` |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về 0.4 | Gửi Claude dòng cuối `/opt/aidevteam/deploy.log`. Cân nhắc G3 |
| 7 (smoke fail) | Bản 0.5 đang chạy, script **không** tự rollback | Xem mục G rồi Owner quyết định |

## D. Kiểm tra sau deploy (trên VPS)

- [ ] **D1. Container, policy, `notifier`, `worker`.**

  Trạng thái các service:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  ```
  Log policy của `api`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api 2>&1 | grep -E 'policy_' | tail -3
  ```
  Log `notifier`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=20 notifier 2>&1 | grep -E 'notifier' | tail -3
  ```
  Log `worker`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 worker 2>&1 | grep -E 'worker started|Worker instance registered|loop started|error' | tail -5
  ```
  **Mong đợi:**
  - 4 service `api`, `web`, `notifier`, `worker` đều `running` (không `restarting`);
  - `policy_loaded version=1.0.3`;
  - `notifier idle: email disabled`;
  - `worker started: instance=… label=… concurrency=1`, **không** có dòng `loop started` (các cờ đang tắt).
  - `worker` ở trạng thái `restarting` thì làm G3 (api/web không bị ảnh hưởng) và gửi Claude 20 dòng log cuối của `worker`.

- [ ] **D2. Header bảo mật của `api`.**
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
  **Mong đợi:** `200` và đủ 5 header.

- [ ] **D3. Gateway tắt.**
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/support/embed/frame-policy
  ```
  **Mong đợi:** `404`. Khác `404` thì dừng UAT, báo Claude.

- [ ] **D4. Migration đã lên 0043.**
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** `0043` (`support_ticket_task_links`).

## E. Sau deploy (UAT)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, không đăng nhập):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
  **Mong đợi:** `200` hoặc redirect về `/login` cùng domain; đủ HSTS, `X-Content-Type-Options`, CSP.

- [ ] **E2. UAT trên production** tại `https://aicenter.conix.cloud`. Chỉ dùng dữ liệu giả `Test …`. Các mục **chặn**:
  1. Đăng nhập GitHub, vào dashboard mới (khối "Việc cần làm", KPI). Dữ liệu cũ còn nguyên. Đăng xuất rồi đăng nhập lại được.
  2. Một project → Kanban → một task, không lỗi. Form tạo project/task **mở sẵn**.
  3. Dispatch một task giả tới worker mock: run chuyển `QUEUED` → `RUNNING` → `SUCCESS` trong vòng khoảng 1 phút, tóm tắt `mock run`, xem được log/run.
  4. `/support`: tạo sản phẩm hỗ trợ `Test …` bằng form mới, thêm environment `staging`. Ô `secret_ref` **không** hiện giá trị đã lưu khi mở lại form sửa.
  5. `/approvals` mở được, **không** có nút duyệt (O-07). Release 0.5 hiện trong danh sách manifest (nhờ A8).
  6. Đăng nhập bằng một tài khoản `maintainer` (nếu có): xem được danh sách ticket; `viewer` thì không thấy mục ticket.
  7. Trên **điện thoại thật**: thanh điều hướng dưới hoạt động; danh sách project, task, run hiển thị dạng thẻ, không cuộn ngang; form lưu được.

  Mục không chặn và ca âm: `docs/releases/next/UAT_CHECKLIST.md`. "Staging" trong file đó đọc là production (D-2026-12-02-03).

- [ ] **E3. Ký UAT.** Các mục chặn đều đạt thì Owner comment một dòng, không sửa, trên PR manifest:
  ```text
  /approve-uat sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f
  ```
  Mục 1, 2 hoặc 5 fail thì rollback (mục G) thay vì ký. Mục 3 fail thì G3 (dừng worker), rồi Owner quyết định có giữ 0.5 không.

- [ ] **E4. Sau UAT: đưa project thật `tdcx` vào.** Làm theo `docs/operations/PROJECT_ONBOARDING.md` §2–§7. Đây là bước vận hành, **không** nằm trong approval release.

## F. Ghi nhận

Gửi Claude:
- **khối tóm tắt** `release.sh` in ở bước C1;
- kết quả A8, A9, D1–D4, E1, E2.

**Không** gửi nội dung `app.env`. Claude chạy `pnpm release:report` để soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md`.

## G. Rollback

- [ ] **G1. Quay image về 0.4 (`2c96348`).**
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
- [ ] **G2.** Không cần dừng `notifier`: image 0.4 có `notifier-main.js`.
- [ ] **G3. Dừng `worker`** khi Owner không muốn worker mock chạy, hoặc worker restart liên tục:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop worker
  ```
  Lần `deploy.sh` sau sẽ bật lại `worker`. Muốn bỏ hẳn thì khôi phục `compose.yaml.0.4`; khi đó `--remove-orphans` sẽ xoá container `worker`.
- Schema giữ ở 0043 (manifest §5). **Không** chạy `migrate down`.
- Nếu dữ liệu hỏng: tạo DB rỗng, khôi phục file backup bước C1 bằng `/opt/aidevteam/restore.sh --file <BACKUP_FILE> --target-db <EMPTY_DB> --yes`, sau khi Owner phê duyệt.
