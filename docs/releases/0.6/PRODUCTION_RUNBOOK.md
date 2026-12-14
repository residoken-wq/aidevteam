# Release 0.6: Production runbook (train 14/12/2026, khung 09:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (`CLAUDE.md` §0, §2-1).
> SHA, image và digest lấy từ `RELEASE_MANIFEST.md` và `manifest.json` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
> Soạn từ runbook 0.5 (`docs/releases/0.5/PRODUCTION_RUNBOOK.md`, policy 1.0.3). **Mỗi khối mã chỉ chứa một lệnh.**
> Owner chốt 14/12/2026: **khung 09:00 ngày 14/12/2026**. Deploy không sớm hơn **08:45**.
>
> Khác Release 0.5:
> - **Cài lại 2 script lên VPS:** `release.sh` (kiểm thêm 4 cờ), `collect-evidence.sh` (gom thêm log `worker`). `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh` **không đổi**.
> - 3 migration mới `0044`–`0046` (manifest §5).
> - A5 kiểm thêm 7 cờ mới, gồm 3 cờ `CODING_RUNNER_*` mà `release.sh` không kiểm.
> - **Không** cài gì từ `deploy/runner/` lên VPS production. Các script đó dành cho VPS runner (D6-6c).
> - Rollback có thêm bước G0 (worker `remote_coding`).

## A. Chuẩn bị (trước 08:45, chưa cần approval)

- [ ] **A1. Lấy mã nguồn đúng commit `83df9e4`.** PR #232 phải được **merge trước A1**, vì A8 cần `docs/releases/0.6/manifest.json` trên `main`. Merge PR chỉ thêm tài liệu, không đổi digest.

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
  Commit in ra phải là `83df9e4`, hoặc mới hơn nhưng chỉ thêm tài liệu release (PR manifest này). Nếu khác, dừng và báo Claude.

- [ ] **A2. Lưu bản cũ, cài script mới, đối chiếu checksum.**

  Lưu `release.sh` 0.5:
  ```bash
  sudo cp -a /opt/aidevteam/release.sh /opt/aidevteam/release.sh.0.5
  ```
  Lưu `collect-evidence.sh` 0.5:
  ```bash
  sudo cp -a /opt/aidevteam/collect-evidence.sh /opt/aidevteam/collect-evidence.sh.0.5
  ```
  Cài `release.sh`:
  ```bash
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/release.sh
  ```
  Cài `collect-evidence.sh`:
  ```bash
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/collect-evidence.sh
  ```
  Đối chiếu checksum (gồm `compose.yaml` để xác nhận không đổi):
  ```bash
  sha256sum /opt/aidevteam/release.sh /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/collect-evidence.sh /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/compose.yaml /tmp/aidevteam-src/deploy/compose.yaml
  ```
  **Mong đợi:** từng cặp checksum **trùng khớp**. Cặp `compose.yaml` khác nhau thì dừng, báo Claude (0.6 không đổi `compose.yaml`).

- [ ] **A3. Tạo file release-env `/etc/aidevteam/release-0.6.env`.** Chép từ file 0.5, đổi 2 dòng image, **không** thêm khoá gate (chạy `--manual-approval`).

  Chép file:
  ```bash
  sudo cp -a /etc/aidevteam/release-0.5.env /etc/aidevteam/release-0.6.env
  ```
  Đổi image:
  ```bash
  sudo sed -i -e 's#^API_IMAGE=.*#API_IMAGE=ghcr.io/residoken-wq/aidevteam-api@sha256:1326968bc5efb78030d3299fe9f525636cc7b65b50b5c08fdff36c80c64e5a06#' -e 's#^WEB_IMAGE=.*#WEB_IMAGE=ghcr.io/residoken-wq/aidevteam-web@sha256:8162c6116dcaf5f9f6e0de35ab14d8ce86abcba646d7ba4b4bc77175f6fda449#' /etc/aidevteam/release-0.6.env
  ```
  Kiểm tra dòng image (file không chứa secret):
  ```bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-0.6.env
  ```
  Kiểm tra quyền:
  ```bash
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-0.6.env
  ```
  **Mong đợi:** 2 dòng image đúng digest trên; quyền `root:root 600`.

- [ ] **A4. Pull image trước.** Không đổi trạng thái đang chạy.

  Pull image api:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:1326968bc5efb78030d3299fe9f525636cc7b65b50b5c08fdff36c80c64e5a06
  ```
  Pull image web:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-web@sha256:8162c6116dcaf5f9f6e0de35ab14d8ce86abcba646d7ba4b4bc77175f6fda449
  ```

- [ ] **A5. Kiểm tra cờ trong `app.env`.** Lệnh chỉ in **tên** biến đang bật, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED|SUPPORT_GATEWAY_ENABLED|SUPPORT_RETENTION_ENABLED|WORKER_API_ENABLED|WORKER_API_CODING_ENABLED|WORKER_API_PUBLISH_ENABLED|CODING_RUNNER_ENABLED|CODING_RUNNER_REPO_SYNC_ENABLED|CODING_RUNNER_PUBLISH_ENABLED|NOTIFICATION_EMAIL_ENABLED|NOTIFICATION_RULES_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** `none set`. Nếu có dòng nào in ra, dừng và báo Claude **tên** biến. Nếu Owner đã bật một cờ theo quyết định riêng (ví dụ D-4 bước 1), ghi tên cờ và số quyết định vào báo cáo; `release.sh` sẽ hỏi xác nhận `yes`.

- [ ] **A6. Migration đang ở 0043.** Chạy bằng user vận hành, dùng `.pgpass` như khi backup:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** migration cuối là `0043` (`support_ticket_task_links`). Nếu đã có `0044` trở lên thì dừng, báo Claude.

- [ ] **A7. Dry-run `release.sh`.** URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép (PR manifest là #232):
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.6.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/232#issuecomment-1" --manual-approval --dry-run
  ```
  **Mong đợi:**
  - đủ `==> [1/8]` … `[8/8]`, có dòng `MANUAL APPROVAL MODE: gate not run (policy phase 1)`;
  - dòng `Feature flags checked:` có thêm `SUPPORT_RETENTION_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_PUBLISH_ENABLED`;
  - `DRY-RUN: skip backup.sh`, `DRY-RUN: skip migrate status/up`;
  - exit 0, không có `ERROR`/`die`.

  Lỗi ở bước 1 (`release-env must be owned by root`, `invalid line`, `unknown key`, `gate keys missing`, `partial gate configuration`) thì sửa A3 rồi chạy lại.

- [ ] **A8. Đăng ký `manifest.json` vào `release_manifests` (project `conix/aidevteam`) TRƯỚC khi Owner comment.** Dùng image api **0.5** (bảng `release_manifests` đã có; migration 0044–0046 chưa chạy). `228839459` là GitHub user ID của Owner (có trong allowlist):
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env -v /tmp/aidevteam-src/docs/releases/0.6/manifest.json:/tmp/manifest.json:ro ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6 node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam /tmp/manifest.json 228839459
  ```
  **Mong đợi:** in `digest=sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec target_sha=83df9e45c9fb3c8a410daaf7fb8131dbc3c55225 created`. Digest khác thì dừng, báo Claude.

  > Như 0.5, không mở release train bằng CLI: chế độ `--manual-approval` không dùng train trong DB. Lô 09:00 ngày 14/12 được ghi trong `APPROVAL_RECORD.md`.

## B. Owner duyệt (trong vòng 120 phút trước C1)

- [ ] **B0.** Owner đọc `RELEASE_MANIFEST.md` §2 (phạm vi 23 PR, không chỉ #227, #230, #231) và §6.1 (thay đổi rủi ro cao). Không đồng ý mục nào thì **không** làm B1; báo Claude.
- [ ] **B1.** Owner comment trên PR manifest Release 0.6, **đúng một dòng**, **không sửa sau khi gửi**:
  ```text
  /approve-production sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec
  ```
  Approval có hiệu lực **120 phút** từ lúc comment. Comment bị sửa thì không hợp lệ; khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả ID `228839459`, digest khớp, comment chưa sửa, còn trong TTL. Người vận hành lấy link comment (nút `…` → "Copy link", dạng `…/pull/232#issuecomment-<ID>`).

## C. Release (một lệnh, không sớm hơn 08:45)

- [ ] **C1.** Chạy lệnh A7, **bỏ** `--dry-run`, thay URL giả bằng link comment B2, thêm `--skip-public-smoke`:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.6.env --approval-ref "<link comment /approve-production>" --manual-approval --skip-public-smoke
  ```
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó bị timeout. Domain được kiểm ở E1.
  - **Mong đợi:** exit 0. Khối tóm tắt cuối có:
    - backup (`file=… sha256=…`);
    - migration `0044_support_ticket_severity_decisions`, `0045_support_tickets_closed_at`, `0046_workers_remote_coding_type`;
    - `result=OK`, smoke PASS;
    - `Evidence saved: …`.

Lỗi ở bất kỳ bước nào: giữ nguyên trạng thái, rồi gom bằng chứng (chỉ đọc, không đọc `app.env`/`.pgpass`):
```bash
sudo /opt/aidevteam/collect-evidence.sh
```

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–4 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 5 (migrate) | Bản 0.5 vẫn chạy. Một phần migration có thể đã áp; DB mới hơn image vẫn được chấp nhận | Dừng, gửi Claude output bước 5. **Không** chạy `migrate down` |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về 0.5 | Gửi Claude dòng cuối `/opt/aidevteam/deploy.log` và log `worker` (`collect-evidence.sh` đã gom) |
| 7 (smoke fail) | Bản 0.6 đang chạy, script **không** tự rollback | Xem mục G rồi Owner quyết định |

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
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 worker 2>&1 | grep -E 'worker started|worker failed|loop started|error' | tail -5
  ```
  **Mong đợi:**
  - 4 service `api`, `web`, `notifier`, `worker` đều `running` (không `restarting`);
  - `policy_loaded version=1.0.3`;
  - `worker started: instance=… label=… concurrency=1`, **không** có `worker failed to start` và **không** có dòng `loop started` (các cờ đang tắt).
  - `worker` ở trạng thái `restarting` hoặc có `invalid worker configuration` thì gửi Claude 20 dòng log cuối của `worker` (log đã lọc, không chứa giá trị secret). api/web không bị ảnh hưởng.

- [ ] **D2. Header bảo mật của `api`.**
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
  **Mong đợi:** `200` và đủ 5 header.

- [ ] **D3. Gateway và Worker API tắt.**

  Gateway:
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/support/embed/frame-policy
  ```
  Worker API:
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/worker-api/v1/instances
  ```
  **Mong đợi:** cả hai `404`. Worker API trả `401` nghĩa là `WORKER_API_ENABLED` đang bật: dừng UAT, báo Claude. Mã khác `404` cũng dừng, báo Claude.

- [ ] **D4. Migration đã lên 0046.**
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  ```
  **Mong đợi:** `0046` (`workers_remote_coding_type`).

## E. Sau deploy (UAT)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, không đăng nhập):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
  **Mong đợi:** `200` hoặc redirect về `/login` cùng domain; đủ HSTS, `X-Content-Type-Options`, CSP.

- [ ] **E2. UAT trên production** tại `https://aicenter.conix.cloud`. Chỉ dùng dữ liệu giả `Test …`. Các mục **chặn**:
  1. Đăng nhập GitHub, vào dashboard. Dữ liệu cũ còn nguyên. Đăng xuất rồi đăng nhập lại được.
  2. Một project → Kanban → một task, không lỗi.
  3. Dispatch một task giả tới worker **mock**: run chuyển `QUEUED` → `RUNNING` → `SUCCESS` trong vòng khoảng 1 phút, tóm tắt `mock run`, xem được log/run.
  4. `/approvals` mở được, **không** có nút duyệt (O-07). Release 0.6 hiện trong danh sách manifest (nhờ A8).
  5. Một ticket `Test …` có sẵn (nếu có): `maintainer` hoặc `org_admin` chốt SEV với lý do ≥ 10 ký tự, lịch sử hiện quyết định. Không có ticket thì ghi `N/A`.

  Mục **không chặn** (ca âm D6-8): tạo worker `Test remote` loại `remote_coding`, dispatch một task giả tới nó. **Mong đợi:** bị từ chối với thông báo Worker API đang tắt, không tạo run. Sau đó **lưu trữ** worker `Test remote` để G0 không cần làm gì.

  Mục không chặn khác: `docs/releases/next/UAT_CHECKLIST.md`. "Staging" trong file đó đọc là production (D-2026-12-02-03).

- [ ] **E3. Ký UAT.** Các mục chặn đều đạt thì Owner comment một dòng, không sửa, trên PR manifest:
  ```text
  /approve-uat sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec
  ```
  Mục 1, 2 hoặc 4 fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

Gửi Claude:
- **khối tóm tắt** `release.sh` in ở bước C1;
- kết quả A5 (chỉ tên cờ), A8, D1–D4, E1, E2.

**Không** gửi nội dung `app.env`. Claude chạy `pnpm release:report` để soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md`.

## G. Rollback

- [ ] **G0. Kiểm worker `remote_coding` (chỉ đọc) trước khi quay image.** Image 0.5 không biết loại này (manifest §5):
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT count(*) FROM workers WHERE type = 'remote_coding' AND archived_at IS NULL;"
  ```
  **Mong đợi:** `0`. Khác `0` thì lưu trữ các worker đó trên giao diện 0.6 (trang Workers) **trước** G1, rồi chạy lại lệnh trên. Không sửa DB bằng tay.
- [ ] **G1. Quay image về 0.5 (`f51c5de`).**
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
- [ ] **G2.** `compose.yaml` không đổi, nên `worker` và `notifier` chạy lại bằng image 0.5 như trước. Muốn dừng `worker`:
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop worker
  ```
- Script `release.sh.0.5`, `collect-evidence.sh.0.5` (A2) giữ để khôi phục nếu cần; script 0.6 vẫn chạy được với image 0.5.
- Schema giữ ở 0046 (manifest §5). **Không** chạy `migrate down`.
- Nếu dữ liệu hỏng: tạo DB rỗng, khôi phục file backup bước C1 bằng `/opt/aidevteam/restore.sh --file <BACKUP_FILE> --target-db <EMPTY_DB> --yes`, sau khi Owner phê duyệt.
