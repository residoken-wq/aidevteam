# Release 0.8: Production runbook (train đề xuất 19/12/2026, khung 09:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (`CLAUDE.md` §0, §2-1).
> SHA, image và digest lấy từ `RELEASE_MANIFEST.md` và `manifest.json` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
> Soạn từ runbook 0.7 (`docs/releases/0.7/PRODUCTION_RUNBOOK.md`, policy 1.0.3). **Mỗi khối mã chỉ chứa một lệnh.**
> **Khung đề xuất: 09:00 ngày 19/12/2026**, deploy không sớm hơn **08:45**. Owner chốt khung ở A0. Muốn dùng khung 14:00 ngày 18/12 (0.7 chưa deploy nên khung này chưa dùng; policy 1.0.3 không giới hạn deploy trễ trong khung) thì Owner ghi rõ quyết định đó khi báo Claude, trước B1.
>
> **0.8 thay thế 0.7.** Release 0.7 (PR #251) **chưa** deploy và **không** deploy nữa. 0.8 = toàn bộ nội dung 0.7 + #254 (gắn repo GitHub trên giao diện) + 2 PR tài liệu (#250, #251). Production đang chạy 0.6, nên mọi so sánh dưới đây vẫn so với 0.6. Nếu đã làm một phần runbook 0.7 (A2, A3, A8 của 0.7) thì không sao: các bước dưới đây làm lại được, và manifest 0.7 đã đăng ký thì cứ để trong DB.
>
> Khác Release 0.6:
> - Thêm quyền RBAC `project:repo_link` (chỉ `org_admin`) và 3 endpoint gắn/gỡ repo. Quyền nằm trong code, **không** có migration.
> - **Không** có migration. Schema giữ ở `0046`.
> - Chỉ cài lại `release.sh` (kiểm thêm 3 cờ `CODING_RUNNER_*`). `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh`, `collect-evidence.sh` **không đổi**.
> - **Cờ D-6 nấc 1–2 đang bật** trên production. A5 và D3 mong đợi khác 0.6; `release.sh` sẽ hỏi gõ `yes` ở C1.
> - Thêm A9: không deploy khi còn lượt chạy `remote_coding` đang chờ hoặc đang chạy.
> - Rollback không cần bước G0 nữa: image 0.6 đã biết loại worker `remote_coding`.
> - **Không** cài gì từ `deploy/runner/` lên VPS production. VPS runner giữ nguyên.

## A. Chuẩn bị (trước giờ deploy, chưa cần approval)

- [ ] **A0. Xác nhận lô.** Owner chốt khung (mặc định 09:00 ngày 19/12). Trong ngày đó chưa có lô nào deploy ở khung đã chọn, và chưa quá 2 lô/ngày. Có rồi thì dừng, báo Claude.

- [ ] **A1. Lấy mã nguồn.** PR manifest này phải được **merge trước A1**, vì A8 cần `docs/releases/0.8/manifest.json` trên `main`. Merge PR chỉ thêm tài liệu, không đổi digest.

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
  Commit in ra phải là merge commit của PR manifest 0.8 (#255), tức `7b7bdec` + chỉ thêm tài liệu `docs/releases/0.8/`. Claude giữ không merge code vào `main` cho tới khi xong deploy. Nếu khác, dừng và báo Claude.

- [ ] **A2. Lưu bản cũ, cài `release.sh` mới, đối chiếu checksum.**

  Lưu `release.sh` 0.6. Dùng `-n` để **không** ghi đè bản lưu nếu đã làm A2 của runbook 0.7:
  ```bash
  sudo cp -an /opt/aidevteam/release.sh /opt/aidevteam/release.sh.0.6
  ```
  Cài `release.sh`:
  ```bash
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/release.sh
  ```
  Đối chiếu checksum (gồm các script không đổi, để xác nhận):
  ```bash
  sha256sum /opt/aidevteam/release.sh /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/collect-evidence.sh /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/compose.yaml /tmp/aidevteam-src/deploy/compose.yaml /opt/aidevteam/deploy.sh /tmp/aidevteam-src/deploy/deploy.sh
  ```
  **Mong đợi:** từng cặp checksum **trùng khớp**. Cặp nào khác nhau thì dừng, báo Claude tên file.

- [ ] **A3. Tạo file release-env `/etc/aidevteam/release-0.8.env`.** Chép từ file 0.6, đổi 2 dòng image, **không** thêm khoá gate (chạy `--manual-approval`).

  Chép file:
  ```bash
  sudo cp -a /etc/aidevteam/release-0.6.env /etc/aidevteam/release-0.8.env
  ```
  Đổi image:
  ```bash
  sudo sed -i -e 's#^API_IMAGE=.*#API_IMAGE=ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0#' -e 's#^WEB_IMAGE=.*#WEB_IMAGE=ghcr.io/residoken-wq/aidevteam-web@sha256:047f665bb359ba7a2f5055a450a516a6de734c1c5a23473920b3587b70593d99#' /etc/aidevteam/release-0.8.env
  ```
  Kiểm tra dòng image (file không chứa secret):
  ```bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-0.8.env
  ```
  Kiểm tra quyền:
  ```bash
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-0.8.env
  ```
  **Mong đợi:** 2 dòng image đúng digest trên; quyền `root:root 600`.

- [ ] **A4. Pull image trước.** Không đổi trạng thái đang chạy.

  Pull image api:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0
  ```
  Pull image web:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-web@sha256:047f665bb359ba7a2f5055a450a516a6de734c1c5a23473920b3587b70593d99
  ```

- [ ] **A5. Kiểm tra cờ trong `app.env`.** Lệnh chỉ in **tên** biến đang bật, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|SUPPORT_RETENTION_ENABLED|WORKER_API_ENABLED|WORKER_API_CODING_ENABLED|WORKER_API_PUBLISH_ENABLED|CODING_RUNNER_ENABLED|CODING_RUNNER_REPO_SYNC_ENABLED|CODING_RUNNER_PUBLISH_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** đúng 3 dòng, theo nấc 1–2 (manifest §2):
  - `CLAUDE_MANAGER_ENABLED=true`
  - `WORKER_API_ENABLED=true`
  - `WORKER_API_CODING_ENABLED=true`

  Có thêm dòng khác, hoặc thiếu dòng nào, thì dừng và báo Claude **tên** biến. Đặc biệt `WORKER_API_PUBLISH_ENABLED` hay `CODING_RUNNER_*` mà bật thì dừng (nấc 3–4 chưa duyệt).

- [ ] **A6. Migration đang ở 0046.** Chạy bằng user vận hành, dùng `.pgpass` như khi backup:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** `0046` (`workers_remote_coding_type`). Khác thì dừng, báo Claude.

- [ ] **A7. Dry-run `release.sh`.** URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép. PR manifest là #255:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.8.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/255#issuecomment-1" --manual-approval --dry-run
  ```
  - Ở dry-run, bước 3 chỉ in lệnh kiểm cờ (`DRY-RUN: docker run … node -e …`), **không** hỏi `yes`. Cờ được kiểm thật ở C1.
  - **Mong đợi:**
    - đủ `==> [1/8]` … `[8/8]`, có dòng `MANUAL APPROVAL MODE: gate not run (policy phase 1)`;
    - dòng `Feature flags checked:` có thêm `CODING_RUNNER_ENABLED`, `CODING_RUNNER_REPO_SYNC_ENABLED`, `CODING_RUNNER_PUBLISH_ENABLED`;
    - `DRY-RUN: skip backup.sh`, `DRY-RUN: skip migrate status/up`;
    - exit 0, không có `ERROR`/`die`.

  Lỗi ở bước 1 (`release-env must be owned by root`, `invalid line`, `unknown key`, `gate keys missing`, `partial gate configuration`) thì sửa A3 rồi chạy lại.

- [ ] **A8. Đăng ký `manifest.json` vào `release_manifests` (project `conix/aidevteam`) TRƯỚC khi Owner comment.** Dùng image api **0.6** đang chạy. `228839459` là GitHub user ID của Owner (có trong allowlist):
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env -v /tmp/aidevteam-src/docs/releases/0.8/manifest.json:/tmp/manifest.json:ro ghcr.io/residoken-wq/aidevteam-api@sha256:1326968bc5efb78030d3299fe9f525636cc7b65b50b5c08fdff36c80c64e5a06 node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam /tmp/manifest.json 228839459
  ```
  **Mong đợi:** in `digest=sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843 target_sha=7b7bdec441e681f1f61ce010728609582e5c1dff created`. Digest khác thì dừng, báo Claude.

  > Như 0.6, không mở release train bằng CLI: chế độ `--manual-approval` không dùng train trong DB. Khung Owner chốt ở A0 được ghi trong `APPROVAL_RECORD.md`.

- [ ] **A9. Không còn lượt chạy `remote_coding` đang chờ hoặc đang chạy** (chỉ đọc). Deploy khởi động lại `api`; lượt chạy đang dở có thể bị ngắt.
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT count(*) FROM agent_runs r JOIN workers w ON w.id = r.worker_id WHERE w.type = 'remote_coding' AND r.status IN ('QUEUED', 'RUNNING');"
  ```
  **Mong đợi:** `0`. Khác `0` thì chờ lượt chạy xong, hoặc huỷ trên giao diện (trang Lượt chạy), rồi chạy lại lệnh. Không sửa DB bằng tay. Không dispatch task mới tới worker `remote_coding` từ giờ tới khi xong E2.

## B. Owner duyệt (trong vòng 120 phút trước C1)

- [ ] **B0.** Owner đọc `RELEASE_MANIFEST.md` §2 (phạm vi 21 PR, cờ đang bật) và §6.1 (thay đổi rủi ro cao). Không đồng ý mục nào thì **không** làm B1; báo Claude.
- [ ] **B1.** Owner comment trên PR manifest Release 0.8, **đúng một dòng**, **không sửa sau khi gửi**:
  ```text
  /approve-production sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843
  ```
  Approval có hiệu lực **120 phút** từ lúc comment. Comment bị sửa thì không hợp lệ; khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả ID `228839459`, digest khớp, comment chưa sửa, còn trong TTL. Người vận hành lấy link comment (nút `…` → "Copy link", dạng `…/pull/255#issuecomment-<ID>`).

## C. Release (một lệnh, không sớm hơn 15 phút trước khung đã chốt ở A0)

- [ ] **C1.** Chạy lệnh A7, **bỏ** `--dry-run`, thay URL giả bằng link comment B2, thêm `--skip-public-smoke`:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.8.env --approval-ref "<link comment /approve-production>" --manual-approval --skip-public-smoke
  ```
  - Bước 3 in `Enabled feature flags: …` (phải đúng 3 cờ ở A5) rồi hỏi `Confirm release with enabled feature flags? Type 'yes' to continue:`. Gõ `yes`. Chạy lệnh trong terminal thật (không pipe), vì script cần TTY để hỏi. Danh sách cờ khác A5 thì gõ bất kỳ chữ nào khác `yes` để huỷ, rồi báo Claude.
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó bị timeout. Domain được kiểm ở E1.
  - **Mong đợi:** exit 0. Khối tóm tắt cuối có:
    - backup (`file=… sha256=…`);
    - không có migration mới;
    - `result=OK`, smoke PASS;
    - `Evidence saved: …`.

Lỗi ở bất kỳ bước nào: giữ nguyên trạng thái, rồi gom bằng chứng (chỉ đọc, không đọc `app.env`/`.pgpass`):
```bash
sudo /opt/aidevteam/collect-evidence.sh
```

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–5 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về 0.6 | Gửi Claude dòng cuối `/opt/aidevteam/deploy.log` và log `worker` (`collect-evidence.sh` đã gom) |
| 7 (smoke fail) | Bản 0.8 đang chạy, script **không** tự rollback | Xem mục G rồi Owner quyết định |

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
  Log `worker`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 worker 2>&1 | grep -E 'worker started|worker failed|invalid worker configuration|error' | tail -5
  ```
  **Mong đợi:**
  - 4 service `api`, `web`, `notifier`, `worker` đều `running` (không `restarting`);
  - `policy_loaded version=1.0.3`;
  - có `worker started: …`, **không** có `worker failed to start` hay `invalid worker configuration`.
  - Khác mong đợi thì gửi Claude 20 dòng log cuối của service đó (log đã lọc, không chứa giá trị secret).

- [ ] **D2. Header bảo mật của `api`.**
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
  **Mong đợi:** `200` và đủ 5 header.

- [ ] **D3. Gateway tắt, Worker API bật.**

  Gateway:
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/support/embed/frame-policy
  ```
  Worker API (không gửi token):
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/worker-api/v1/instances
  ```
  **Mong đợi:** gateway `404`; Worker API `401` (đang bật theo nấc 1, từ chối vì thiếu token). Worker API trả `404` nghĩa là cờ đã bị tắt: dừng, báo Claude.

- [ ] **D4. Worker từ xa kết nối lại.** Sau C1 khoảng 1–2 phút, trên VPS runner:
  ```bash
  sudo journalctl -u aidevteam-remote-worker --since "10 min ago" --no-pager | tail -20
  ```
  **Mong đợi:** có heartbeat mới sau giờ deploy, không có lỗi lặp lại liên tục. Trên giao diện, trang Worker hiện `soc-1` là **Online** (tính năng mới của 0.8).

## E. Sau deploy (UAT)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, không đăng nhập). Thay `<domain>` bằng domain production:
  ```bash
  curl -sSI https://<domain>/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
  **Mong đợi:** `200` hoặc redirect về `/login` cùng domain; đủ HSTS, `X-Content-Type-Options`, CSP.

- [ ] **E2. UAT trên production.** Chỉ dùng dữ liệu giả `Test …`. Các mục **chặn**:
  1. Đăng nhập GitHub, vào dashboard. Dữ liệu cũ còn nguyên. Menu trái có 3 nhóm **Làm việc / Theo dõi / Cấu hình**. Thẻ "Bắt đầu nhanh" hiện đúng tiến độ. Đăng xuất rồi đăng nhập lại được.
  2. Vào một dự án: trang tổng quan có checklist thiết lập và các tab Tổng quan / Task / … / Worker. Tab Task mở Kanban, không lỗi.
  3. Bấm **+ Tạo task**, chọn mẫu (ví dụ "Sửa lỗi"): task tạo xong, chuyển sang trang task, hợp đồng đã điền sẵn. Trang task có 3 bước.
  4. Dispatch task giả đó tới worker **mock**: lượt chạy chuyển `QUEUED` → `RUNNING` → `SUCCEEDED` trong khoảng 1 phút, thẻ kết quả hiện chữ tiếng Việt, xem được log.
  5. `/approvals` mở được, **không** có nút duyệt (O-07). Release 0.8 hiện trong danh sách manifest (nhờ A8).
  6. Trang `/guide` mở được.
  7. **Gắn repo (mới ở 0.8).** Vào tab **GitHub** của một dự án bằng tài khoản `org_admin`: thấy khối **Gắn repo** và danh sách repo gắn được. Chỉ cần mở xem, **không** bắt buộc gắn hay gỡ repo thật. Nếu thử, chỉ thao tác trên dự án giả `Test …` và gỡ ra sau khi thử.

  Mục **không chặn**:
  - Trang Worker: `soc-1` hiện Online; bấm "Hướng dẫn kết nối" thấy các khối lệnh có nút sao chép.
  - Trang Tài khoản provider: dán thử chuỗi giả trông như key vào ô Tham chiếu secret → bị chặn với cảnh báo. **Không** dán key thật.
  - `docs/releases/next/UAT_CHECKLIST.md`. "Staging" trong file đó đọc là production (D-2026-12-02-03).

- [ ] **E3. Ký UAT.** Các mục chặn đều đạt thì Owner comment một dòng, không sửa, trên PR manifest:
  ```text
  /approve-uat sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843
  ```
  Mục 1, 2, 4, 5 hoặc 7 fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

Gửi Claude:
- **khối tóm tắt** `release.sh` in ở bước C1;
- kết quả A5 (chỉ tên cờ), A8, A9, D1–D4, E1, E2.

**Không** gửi nội dung `app.env`. Claude chạy `pnpm release:report` để soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md`.

## G. Rollback

- [ ] **G1. Quay image về 0.6 (`83df9e4`).**
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
- [ ] **G2.** Kiểm lại D1–D4 với bản 0.6.
- Script `release.sh.0.6` (A2) giữ để khôi phục nếu cần; `release.sh` 0.8 vẫn chạy được với image 0.6.
- Không có migration, nên **không** có gì cần đảo ở DB. **Không** chạy `migrate down`.
- Nếu dữ liệu hỏng: tạo DB rỗng, khôi phục file backup bước C1 bằng `/opt/aidevteam/restore.sh --file <BACKUP_FILE> --target-db <EMPTY_DB> --yes`, sau khi Owner phê duyệt.
