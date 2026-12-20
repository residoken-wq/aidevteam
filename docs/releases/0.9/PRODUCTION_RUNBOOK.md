# Release 0.9: Production runbook (train đề xuất 20/12/2026, khung 14:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (`CLAUDE.md` §0, §2-1).
> SHA, image và digest lấy từ `RELEASE_MANIFEST.md` và `manifest.json` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
> Sinh tự động từ manifest (policy `1.0.3`). **Mỗi khối mã chỉ chứa một lệnh.**
> **Khung đề xuất: 14:00 ngày 20/12/2026**, deploy không sớm hơn **13:45**. Owner chốt khung ở A0.
>
> Khác Release 0.8:
> - **Có 1 migration** `0047_run_patch_proposals` (chỉ thêm bảng). A6 mong đợi `0046`, D5 mong đợi `0047`. `release.sh` tự chạy `migrate up` sau backup.
> - `release.sh` mới có `--manifest` (OPS-12): kiểm image trong release-env khớp `manifest.json` **trước** khi đổi gì, in `Manifest OK (release_version=0.9.0, target_sha=03e2df3…)`. A7 và C1 đều truyền `--manifest`.
> - Không có quyền RBAC mới, không có cờ mới, không đổi `app.env`. Trong `deploy/` chỉ `release.sh` đổi.
> - Tính năng mới (23 PR): xem patch agent đề xuất, tab Hợp đồng, mẫu tính năng lớn + cảnh báo, đồng bộ repo từ GitHub App, thẻ trạng thái GitHub, trạng thái hợp đồng trên task + khoá giao việc coding, báo trước khi sửa hợp đồng đã duyệt, bản nháp phản hồi ticket. Chi tiết `RELEASE_MANIFEST.md` §2.

## A. Chuẩn bị (trước giờ deploy, chưa cần approval)

- [ ] **A0. Xác nhận lô.** Owner chốt khung (mặc định 14:00 ngày 20/12/2026). Trong ngày đó chưa có lô nào deploy ở khung đã chọn, và chưa quá 2 lô/ngày. Có rồi thì dừng, báo Claude.

- [ ] **A1. Lấy mã nguồn.** PR manifest này phải được **merge trước A1**, vì A8 cần `docs/releases/0.9/manifest.json` trên `main`. Merge PR chỉ thêm tài liệu, không đổi digest.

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
  Commit in ra phải là merge commit của PR manifest 0.9 (#277), tức `03e2df3` + chỉ thêm tài liệu `docs/releases/0.9/`. Claude giữ không merge code vào `main` cho tới khi xong deploy. Nếu khác, dừng và báo Claude.

- [ ] **A2. Lưu bản cũ, cài `release.sh` mới, đối chiếu checksum.**

  Lưu `release.sh` 0.8. Dùng `-n` để **không** ghi đè bản lưu nếu đã sao lưu trước đó:
  ```bash
  sudo cp -an /opt/aidevteam/release.sh /opt/aidevteam/release.sh.0.8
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

- [ ] **A3. Tạo file release-env `/etc/aidevteam/release-0.9.env`.** Chép từ file 0.8, đổi 2 dòng image, **không** thêm khoá gate (chạy `--manual-approval`).

  Chép file:
  ```bash
  sudo cp -a /etc/aidevteam/release-0.8.env /etc/aidevteam/release-0.9.env
  ```
  Đổi image:
  ```bash
  sudo sed -i -e 's#^API_IMAGE=.*#API_IMAGE=ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00#' -e 's#^WEB_IMAGE=.*#WEB_IMAGE=ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1#' /etc/aidevteam/release-0.9.env
  ```
  Kiểm tra dòng image (file không chứa secret):
  ```bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-0.9.env
  ```
  Kiểm tra quyền:
  ```bash
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-0.9.env
  ```
  **Mong đợi:** 2 dòng image đúng digest trên; quyền `root:root 600`.

- [ ] **A4. Pull image trước.** Không đổi trạng thái đang chạy.

  Pull image api:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00
  ```
  Pull image web:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1
  ```

- [ ] **A5. Kiểm tra cờ trong `app.env`.** Lệnh chỉ in **tên** biến đang bật, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|SUPPORT_RETENTION_ENABLED|WORKER_API_ENABLED|WORKER_API_CODING_ENABLED|WORKER_API_PUBLISH_ENABLED|CODING_RUNNER_ENABLED|CODING_RUNNER_REPO_SYNC_ENABLED|CODING_RUNNER_PUBLISH_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** đúng 3 dòng:
  - `WORKER_API_ENABLED=true`
  - `WORKER_API_CODING_ENABLED=true`
  - `CLAUDE_MANAGER_ENABLED=true`

  Có thêm dòng khác, hoặc thiếu dòng nào, thì dừng và báo Claude **tên** biến.

- [ ] **A6. Migration đang ở `0046`.** Chạy bằng user vận hành, dùng `.pgpass` như khi backup:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** `0046`. Khác thì dừng, báo Claude.

- [ ] **A7. Dry-run `release.sh`.** URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép. PR manifest là #277:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.9.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/277#issuecomment-1" --manual-approval --dry-run --manifest /tmp/aidevteam-src/docs/releases/0.9/manifest.json
  ```
  - Ở dry-run, bước 3 chỉ in lệnh kiểm cờ (`DRY-RUN: docker run … node -e …`), **không** hỏi `yes`. Cờ được kiểm thật ở C1.
  - **Mong đợi:**
    - có dòng `Manifest OK (release_version=0.9.0, target_sha=03e2df3b263623d6fea23adca78c64547ae9574c)`; không có `WARNING: --manifest not given`;
    - đủ `==> [1/8]` … `[8/8]`, có dòng `MANUAL APPROVAL MODE: gate not run (policy phase 1)`;
    - `DRY-RUN: skip backup.sh`, `DRY-RUN: skip migrate status/up`;
    - exit 0, không có `ERROR`/`die`.

  Lỗi `release-env images do not match manifest` thì A3 đổi image sai: sửa A3 theo đúng digest ở `manifest.json`, chạy lại A7.
  Lỗi ở bước 1 (`release-env must be owned by root`, `invalid line`, `unknown key`, `gate keys missing`, `partial gate configuration`) thì sửa A3 rồi chạy lại.

- [ ] **A8. Đăng ký `manifest.json` vào `release_manifests` (project `conix/aidevteam`) TRƯỚC khi Owner comment.** Dùng image api **0.8** đang chạy. `228839459` là GitHub user ID của Owner (có trong allowlist):
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env -v /tmp/aidevteam-src/docs/releases/0.9/manifest.json:/tmp/manifest.json:ro ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0 node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam /tmp/manifest.json 228839459
  ```
  **Mong đợi:** in `digest=sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867 target_sha=03e2df3b263623d6fea23adca78c64547ae9574c created`. Digest khác thì dừng, báo Claude.

- [ ] **A9. Không còn lượt chạy `remote_coding` đang chờ hoặc đang chạy** (chỉ đọc). Deploy khởi động lại `api`; lượt chạy đang dở có thể bị ngắt.
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT count(*) FROM agent_runs r JOIN workers w ON w.id = r.worker_id WHERE w.type = 'remote_coding' AND r.status IN ('QUEUED', 'RUNNING');"
  ```
  **Mong đợi:** `0`. Khác `0` thì chờ lượt chạy xong, hoặc huỷ trên giao diện (trang Lượt chạy), rồi chạy lại lệnh. Không sửa DB bằng tay. Không dispatch task mới tới worker `remote_coding` từ giờ tới khi xong E2.

## B. Owner duyệt (trong vòng 120 phút trước C1)

- [ ] **B0.** Owner đọc `RELEASE_MANIFEST.md` §2 (phạm vi 23 PR, cờ đang bật) và §6.1 (thay đổi rủi ro cao). Không đồng ý mục nào thì **không** làm B1; báo Claude.
- [ ] **B1.** Owner comment trên PR manifest Release 0.9, **đúng một dòng**, **không sửa sau khi gửi**:
  ```text
  /approve-production sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867
  ```
  Approval có hiệu lực **120 phút** từ lúc comment. Comment bị sửa thì không hợp lệ; khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả ID `228839459`, digest khớp, comment chưa sửa, còn trong TTL. Người vận hành lấy link comment (nút `…` → "Copy link", dạng `…/pull/277#issuecomment-<ID>`).

## C. Release (một lệnh, không sớm hơn 15 phút trước khung đã chốt ở A0)

- [ ] **C1.** Chạy lệnh A7, **bỏ** `--dry-run`, thay URL giả bằng link comment B2, thêm `--skip-public-smoke`:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.9.env --approval-ref "<link comment /approve-production>" --manual-approval --skip-public-smoke --manifest /tmp/aidevteam-src/docs/releases/0.9/manifest.json
  ```
  - Bước 3 in `Enabled feature flags: …` (phải đúng các cờ ở A5) rồi hỏi `Confirm release with enabled feature flags? Type 'yes' to continue:`. Gõ `yes`. Chạy lệnh trong terminal thật (không pipe), vì script cần TTY để hỏi. Danh sách cờ khác A5 thì gõ bất kỳ chữ nào khác `yes` để huỷ, rồi báo Claude.
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó bị timeout. Domain được kiểm ở E1.
  - **Mong đợi:** exit 0. Khối tóm tắt cuối có:
    - backup (`file=… sha256=…`);
    - `result=OK`, smoke PASS;
    - `Evidence saved: …`.

Lỗi ở bất kỳ bước nào: giữ nguyên trạng thái, rồi gom bằng chứng (chỉ đọc, không đọc `app.env`/`.pgpass`):
```bash
sudo /opt/aidevteam/collect-evidence.sh
```

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–5 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về 0.8 | Gửi Claude dòng cuối `/opt/aidevteam/deploy.log` và log `worker` (`collect-evidence.sh` đã gom) |
| 7 (smoke fail) | Bản 0.9 đang chạy, script **không** tự rollback | Xem mục G rồi Owner quyết định |

## D. Kiểm tra sau deploy (trên VPS)

- [ ] **D1. Container, image đang chạy, policy, `notifier`, `worker`.**

  Trạng thái các service:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  ```
  Kiểm tra image đang chạy trong `/opt/aidevteam/release.env`:
  ```bash
  sudo grep -E '^IMAGE_(API|WEB)=' /opt/aidevteam/release.env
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
  - `IMAGE_API=ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00` và `IMAGE_WEB=ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1`;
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

- [ ] **D4. Worker từ xa kết nối lại.** Sau C1 khoảng 1–2 phút, kiểm tra heartbeat qua `worker_instances.last_heartbeat_at` (truy vấn chỉ đọc):
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT name, status, last_heartbeat_at FROM worker_instances ORDER BY last_heartbeat_at DESC NULLS LAST LIMIT 5;"
  ```
  **Mong đợi:** `last_heartbeat_at` cập nhật mới sau giờ deploy. Trên giao diện, trang Worker hiện worker từ xa là **Online**.

- [ ] **D5. Migration sau deploy ở `0047` (`0047_run_patch_proposals`).**
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** `0047` (`0047_run_patch_proposals`). Khác thì dừng, báo Claude.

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
  5. `/approvals` mở được, **không** có nút duyệt (O-07). Release 0.9 hiện trong danh sách manifest (nhờ A8).
  6. Trang `/guide` mở được.
  7. Các ca **UAT-09-01…33** trong `UAT_CHECKLIST.md` cùng thư mục (tính năng mới của 0.9.0, kèm ca âm phân quyền). Ghi kết quả vào cột trống của file đó. Ca nào fail mà làm hỏng luồng chính (đăng nhập, Kanban, giao việc mock, xem lượt chạy) thì coi là **chặn**; ca fail chỉ ở tính năng mới thì ghi lại, Owner quyết giữ hay rollback.
  8. Trạng thái hợp đồng `stale` gần như không xuất hiện qua giao diện (sửa hợp đồng đã duyệt → về **Chờ duyệt**, `docs/ux/CONTRACT_LIFECYCLE.md`). Không cần tìm ca `stale`.

  Mục **không chặn**:
  - Trang Worker: worker từ xa hiện Online; bấm "Hướng dẫn kết nối" thấy các khối lệnh có nút sao chép.
  - Trang Tài khoản provider: dán thử chuỗi giả trông như key vào ô Tham chiếu secret → bị chặn với cảnh báo. **Không** dán key thật.

- [ ] **E3. Ký UAT.** Các mục chặn đều đạt thì Owner comment một dòng, không sửa, trên PR manifest:
  ```text
  /approve-uat sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867
  ```
  Mục chặn fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

Gửi Claude:
- **khối tóm tắt** `release.sh` in ở bước C1;
- kết quả A5 (chỉ tên cờ), A8, A9, D1–D5, E1, E2.

**Không** gửi nội dung `app.env`. Claude chạy `pnpm release:report` để soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md`.

## G. Rollback

- [ ] **G1. Quay image về 0.8 (`7b7bdec`, api: `ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0`, web: `ghcr.io/residoken-wq/aidevteam-web@sha256:047f665bb359ba7a2f5055a450a516a6de734c1c5a23473920b3587b70593d99`).**
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
- [ ] **G2.** Kiểm lại D1–D5 với bản 0.8.
- Script `release.sh.0.8` (A2) giữ để khôi phục nếu cần; `release.sh` 0.9 vẫn chạy được với image 0.8.
- **Không** `migrate down` trên production. Bảng `run_patch_proposals` (`0047`) ở lại sau rollback; code 0.8 không đọc hay ghi bảng này, các bảng cũ không đổi, nên image 0.8 chạy được trên schema `0047`. Đánh giá này dựa trên đọc code, chưa chạy thử với Docker (`UNVERIFIED`, KI-013). Patch đã lưu trong lúc chạy 0.9.0 vẫn còn trong DB và sẽ hiện lại khi lên lại 0.9.x.
- Nếu dữ liệu hỏng: tạo DB rỗng, khôi phục file backup bước C1 bằng `/opt/aidevteam/restore.sh --file <BACKUP_FILE> --target-db <EMPTY_DB> --yes`, sau khi Owner phê duyệt.
