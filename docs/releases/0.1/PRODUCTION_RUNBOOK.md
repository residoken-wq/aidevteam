# Release 0.1 — Runbook deploy production (từng bước)

> Soạn 02/12/2026 · Người soạn: Claude (AI). Người vận hành (Owner) tự chạy mọi lệnh trên VPS. Claude **không** đăng nhập VPS, **không** nhận secret hay token.
>
> **Môi trường:** VPS `192.168.250.40` (D-2026-12-02-05), web `:3301`, api chỉ nghe ở `127.0.0.1:3001`, NPM `192.168.250.10`, domain `https://aicenter.conix.cloud`. Không dùng staging (D-2026-12-02-03).
>
> **Release:**
> - `target_sha` `699365c76c31a07d6237cec5715e0774b7406ec3`;
> - api `ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d`;
> - web `ghcr.io/residoken-wq/aidevteam-web@sha256:bcefbe31966c884ae4ba25a8d5f55cd421a45504a80a26c1b66f872ae2d2c153`.
>
> **Trạng thái:** đã chạy thật ngày 02/12/2026 cho Release 0.1 (xem `POST_RELEASE_REPORT.md`); runbook đã sửa theo các lỗi gặp khi chạy. Trước đó (`UNVERIFIED`): Lần chạy đầu sẽ là trên production (E-1). Nếu một bước cho kết quả khác "Kết quả mong đợi" thì **dừng lại**, chưa sang bước sau, và gửi output cho Claude. Nhớ xoá secret khỏi output trước khi gửi.

Ở mỗi bước, đánh dấu `[x]` khi xong và ghi giờ.

---

## A. Chuẩn bị trên GitHub (làm trước, không cần VPS)

- [ ] **A1. OAuth App đăng nhập production.** *Settings → Developer settings → OAuth Apps → New OAuth App*:
  - Homepage URL: `https://aicenter.conix.cloud`;
  - Authorization callback URL: `https://aicenter.conix.cloud/auth/github/callback`;
  - ghi **Client ID**;
  - tạo **Client secret**, chỉ dán vào `app.env` ở bước B4.

  App này **khác** GitHub App `conixaicenter`.
- [ ] **A2. Token pull image** (D-2026-12-02-04). *Developer settings → Tokens (classic) → Generate new token (classic)*:
  - **chỉ** tick `read:packages`;
  - Expiration 90 ngày;
  - ghi ngày hết hạn.

  Token chỉ dùng ở bước B3.

## B. Chuẩn bị VPS `192.168.250.40`

- [ ] **B1. Kiểm tra công cụ.**
  ```bash
  docker --version && docker compose version && psql --version && pg_dump --version
  ```
  **Kết quả mong đợi:** cả 4 lệnh đều in ra phiên bản. Ghi các phiên bản vào `ENVIRONMENT_INVENTORY.md`.

- [ ] **B2. Lấy file deploy từ `main`** (đã có IP mới) và tạo thư mục.
  ```bash
  sudo mkdir -p /opt/aidevteam /etc/aidevteam /var/backups/aidevteam
  ```
  ```bash
  rm -rf /tmp/aidevteam-src && git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src && git -C /tmp/aidevteam-src log --oneline -1 && ls /tmp/aidevteam-src/deploy
  ```
  **Bắt buộc `--branch main`:** branch mặc định của repo trên GitHub đang là `claude/eager-hamilton-m9n8ig` (không có `deploy/`). Kết quả mong đợi: commit `main` mới nhất và 5 file `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `host.env.example`.
  ```bash
  sudo cp /tmp/aidevteam-src/deploy/{compose.yaml,deploy.sh,backup.sh,restore.sh} /opt/aidevteam/ && sudo cp /tmp/aidevteam-src/deploy/host.env.example /opt/aidevteam/host.env && sudo chmod 755 /opt/aidevteam/*.sh
  ```
  **Kết quả mong đợi:** `grep WEB_PUBLISH /opt/aidevteam/host.env` cho ra `192.168.250.40` và `3301`.

- [ ] **B3. Đăng nhập ghcr.io.** Lệnh có dấu nhắc; token không hiện lên màn hình và không vào lịch sử shell. Dán token rồi Enter.
  ```bash
  read -rsp "GHCR token: " GHCR_TOKEN && echo && printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u residoken-wq --password-stdin; unset GHCR_TOKEN
  ```
  Dùng thẳng `docker login … --password-stdin` thì lệnh **chờ EOF** (trông như bị treo): dán token, Enter, rồi **Ctrl+D**. Cách đó còn hiện token lên terminal (02/12).
  **Kết quả mong đợi:** `Login Succeeded`. Sau đó chạy:
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d
  ```
  Lệnh pull phải tải được image.

- [ ] **B4. Tạo `/etc/aidevteam/app.env`** (quyền `600`, chủ sở hữu root). Tên biến lấy theo `.env.example`; **giá trị thật chỉ nằm trên VPS**:
  ```
  DATABASE_URL=postgres://aidevteam:<password hex ở B5>@192.168.250.40:5432/aidevteam
  PUBLIC_BASE_URL=https://aicenter.conix.cloud
  GITHUB_OAUTH_CLIENT_ID=<từ A1>
  GITHUB_OAUTH_CLIENT_SECRET=<từ A1>
  SESSION_TTL_MINUTES=480
  TRUSTED_PROXY_IPS=172.30.250.0/24
  APPROVAL_REPO=residoken-wq/aidevteam
  MOCK_WORKER_ENABLED=false
  CLAUDE_MANAGER_ENABLED=false
  ```
  - **Không** đặt `GITHUB_WEBHOOK_*`, `GITHUB_SYNC_*`, `ANTHROPIC_API_KEY` cho 0.1 (manifest §2).
  - Không thêm `NODE_ENV`; image đã đặt sẵn `production`.
  - **Không thêm `PORT`.** `compose.yaml` nạp file này cho **cả** `api` và `web`; `PORT=3001` làm `web` nghe nhầm cổng 3001 thay vì 3000 → `:3301` bị `connection refused/reset` (gặp khi deploy 02/12). Mỗi image đã tự đặt cổng.
  - `DB_HOST` là IP LAN của VPS, **không** `localhost`: trong container, `localhost` là chính container.

  ```bash
  sudo chown root:root /etc/aidevteam/app.env && sudo chmod 600 /etc/aidevteam/app.env
  ```

- [ ] **B5. DB production (PostgreSQL trên chính VPS).** Ngày 02/12 VPS chỉ có client (`psql`, `pg_dump`), chưa có server.
  1. Cài server **cùng major** với `pg_dump` (`psql --version`): `apt-get install -y postgresql` rồi `systemctl enable --now postgresql`. Kiểm tra: `sudo -u postgres psql -Atc 'select version()'` (≥ 13).
  2. Password chỉ gồm hex (không phải mã hoá URL): `openssl rand -hex 24`. Không gửi đi đâu.
  3. User + DB:
     ```bash
     sudo -u postgres psql -v ON_ERROR_STOP=1 -c 'CREATE ROLE aidevteam LOGIN' -c 'CREATE DATABASE aidevteam OWNER aidevteam' -c 'REVOKE ALL ON DATABASE aidevteam FROM PUBLIC' && sudo -u postgres psql -c 'password aidevteam'
     ```
  4. `postgresql.conf`: `listen_addresses = 'localhost,192.168.250.40'`, rồi `systemctl restart postgresql`.
  5. `pg_hba.conf` (đường dẫn: `sudo -u postgres psql -Atc 'show hba_file'`) — **cả hai dòng, trước mục C**, rồi `select pg_reload_conf()`:
     ```
     host  aidevteam  aidevteam  192.168.250.40/32  scram-sha-256
     host  aidevteam  aidevteam  172.30.250.0/24    scram-sha-256
     ```
     Dòng 2 cho mạng container. Bước C chạy `--network host` nên **không** phát hiện thiếu dòng này; 02/12 thiếu dòng này làm `/health/ready` trả 503 (`no pg_hba.conf entry for host "172.30.250.x"`).
  6. Chặn 5432 khỏi LAN: chỉ cho `127.0.0.1`, `192.168.250.40`, `172.30.250.0/24` (ufw hoặc iptables INPUT).
  7. `/root/.pgpass` (quyền `600`): `192.168.250.40:5432:aidevteam:aidevteam:<password>`.
  8. Kiểm tra: `psql "host=192.168.250.40 dbname=aidevteam user=aidevteam" -c 'select 1'` (không hỏi password).

- [ ] **B6. Firewall: chỉ NPM được vào `:3301`** (CICD.md §3.4).
  ```bash
  sudo iptables -I DOCKER-USER -p tcp -m conntrack --ctorigdstport 3301 --ctdir ORIGINAL ! -s 192.168.250.10 -j DROP
  ```
  Lưu rule bền qua reboot (`netfilter-persistent save`, nếu VPS dùng gói này).

- [ ] **B7. NPM Proxy Host.**
  - `aicenter.conix.cloud` → `http://192.168.250.40:3301`;
  - SSL + Force SSL.

## C. Migrate DB (trước khi deploy image)

`/health/ready` trả 503 khi schema chưa đúng phiên bản. Nếu deploy trước khi migrate, `deploy.sh` sẽ đánh fail. Release đầu chưa có bản trước, nên auto-rollback sẽ bị bỏ qua.

Đường dẫn CLI đã kiểm chứng ngày 02/12 bằng cách dựng lại bundle image cục bộ (`pnpm deploy --legacy --prod`): có `node_modules/@aidevteam/db/dist/{cli,allowlist-cli,admin-cli}.js` và migration 0001–0025. **Chưa** chạy trên image thật.

Lệnh dùng `--network host` để container tới được DB theo `DATABASE_URL`, giống như khi chạy từ VPS.

- [ ] **C1. Trạng thái trước khi migrate.**
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d node node_modules/@aidevteam/db/dist/cli.js status
  ```
  **Kết quả mong đợi:** 25 migration đang ở trạng thái pending, chưa có migration nào được áp.
- [ ] **C2. Migrate.** Chạy lệnh của C1, thay `status` bằng `up`. **Kết quả mong đợi:** áp 0001…0025, không lỗi.
- [ ] **C3. Kiểm tra lại.** Chạy lại `status`. **Kết quả mong đợi:** cả 25 migration đã áp.
- [ ] **C4. Backup sau migrate** (E-1c). Ghi tên file và checksum vào mục F.
  ```bash
  PGHOST=192.168.250.40 PGUSER=aidevteam PGDATABASE=aidevteam BACKUP_DIR=/var/backups/aidevteam /opt/aidevteam/backup.sh && ls -l /var/backups/aidevteam
  ```
  Password đọc từ `.pgpass` của root.

## D. Approval rồi deploy

- [ ] **D1. Dry-run.** Chưa có comment approval, nên dùng URL **giả đúng định dạng** `"https://github.com/residoken-wq/aidevteam/pull/<PR manifest>#issuecomment-1"` (đặt trong ngoặc kép; để nguyên `<…>` thì bash hiểu `<` là chuyển hướng). Dry-run không ghi `deploy.log`.
  ```bash
  sudo /opt/aidevteam/deploy.sh --dry-run --image api=ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d --image web=ghcr.io/residoken-wq/aidevteam-web@sha256:bcefbe31966c884ae4ba25a8d5f55cd421a45504a80a26c1b66f872ae2d2c153 --approval-ref "https://github.com/residoken-wq/aidevteam/pull/84#issuecomment-1" --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
  **Kết quả mong đợi:** in ra các lệnh `docker compose … pull/up` và `DRY-RUN: health check`; không có `die`.
- [ ] **D2. Owner duyệt.** Comment trên **PR manifest mới nhất** (PR chứa runbook này):
  ```
  /approve-production <release_manifest_digest>
  ```
  Digest ghi trong mô tả PR. Từ lúc comment, approval có hiệu lực **120 phút** (`ttl_minutes`, D-2026-12-02-07).
- [ ] **D3. Đối chiếu và ghi `APPROVAL_RECORD.md`** (§2, 9 trường):
  - comment do GitHub user ID `228839459` viết;
  - digest trong comment khớp digest tính lại;
  - còn trong 120 phút;
  - SHA và image khớp manifest.
- [ ] **D4. Deploy thật.** Chạy lệnh D1, **bỏ** `--dry-run`, và thay `<approval-url>` bằng link comment `/approve-production`.
  **Kết quả mong đợi:** `action=deploy result=OK` trong `/opt/aidevteam/deploy.log`, exit 0.
  Nếu `HEALTH_FAILED`: chuyển sang mục G.

## E. Sau deploy: kiểm tra và UAT (E-2)

- [ ] **E1. Health.**
  - Trên VPS: `curl -fsS http://127.0.0.1:3001/health/ready` → 200.
  - Từ NPM server: `curl -I http://192.168.250.40:3301/` → có phản hồi HTTP.
  - Từ một máy LAN **khác**: cùng lệnh → **timeout** (firewall B6 hoạt động).
  - Trình duyệt: `https://aicenter.conix.cloud` → trang đăng nhập.
- [ ] **E1b. Smoke test sau deploy (chạy tay, D-2026-12-04-01).** Copy `deploy/smoke.sh` sang `/opt/aidevteam/smoke.sh` (quyền `755`) nếu chưa có, rồi chạy tay (chỉ GET, không đăng nhập/cookie/secret):
  ```bash
  sudo cp /tmp/aidevteam-src/deploy/smoke.sh /opt/aidevteam/smoke.sh && sudo chmod 755 /opt/aidevteam/smoke.sh
  /opt/aidevteam/smoke.sh --api-url http://127.0.0.1:3001 --web-url http://192.168.250.40:3301 --public-url https://aicenter.conix.cloud
  ```
  (Nếu VPS không tự nối tới domain công khai qua NPM, chạy trên VPS không có `--public-url`, rồi kiểm tra lại với `--public-url` từ máy có đường tới NPM.)
  **Kết quả mong đợi:** mọi bước in `PASS …`, exit `0`. Nếu có `FAIL …` (exit `1`), dừng lại kiểm tra trước khi sang E2/E3.
- [ ] **E2. Cho Owner đăng nhập** (allowlist là đăng nhập; role là quyền; hai việc tách riêng). Đặt `IMG` = image api ở trên:
  ```bash
  IMG=ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d
  ```
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env $IMG node node_modules/@aidevteam/db/dist/allowlist-cli.js add 228839459 "Owner"
  ```
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env $IMG node node_modules/@aidevteam/db/dist/admin-cli.js org create conix "Conix"
  ```
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env $IMG node node_modules/@aidevteam/db/dist/admin-cli.js role grant 228839459 conix org_admin
  ```
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env $IMG node node_modules/@aidevteam/db/dist/admin-cli.js platform grant 228839459 "Owner"
  ```
  - `228839459` là GitHub user ID số của `residoken-wq`, lấy từ API công khai `https://api.github.com/users/residoken-wq`.
  - **Không** chạy `seed`; seed bị chặn khi `NODE_ENV=production`.
- [ ] **E3. UAT trên production** theo `UAT_CHECKLIST.md`. Mục 0 và mục 9 thay "staging" bằng production. Dùng **dữ liệu giả** (`Test …`, `@example.com`).
  - Các mục "Chặn" (1, 2, 8) fail → rollback (mục G).
  - Ký UAT bằng comment `/approve-uat <digest>` trên PR manifest (ô "Add a comment", không dùng Submit review).
  - Restore thử (U8-1) — vào DB thử, **không** đụng DB production; chạy bằng user `postgres` qua Unix socket (`restore.sh` bắt buộc `PGHOST`):
    ```bash
    D=<tên file .dump>; install -d -m 700 -o postgres /tmp/uat-restore && install -m 600 -o postgres /var/backups/aidevteam/$D /var/backups/aidevteam/$D.sha256 /tmp/uat-restore/ && sudo -u postgres createdb aidevteam_restore_test && sudo -u postgres env PGHOST=/var/run/postgresql /opt/aidevteam/restore.sh --file /tmp/uat-restore/$D --target-db aidevteam_restore_test --yes; sudo -u postgres dropdb --if-exists aidevteam_restore_test; rm -rf /tmp/uat-restore
    ```

## F. Ghi nhận

- [ ] **F1.** Ghi vào `docs/releases/0.1/` (Claude soạn post-release report khi nhận được thông tin):
  - giờ deploy;
  - kết quả các bước;
  - tên file backup + checksum;
  - link approval;
  - kết quả UAT.

  **Không** ghi secret, token hay `DATABASE_URL`.

## G. Rollback

- **Release đầu** (chưa có bản trước): dừng stack, dữ liệu DB giữ nguyên.
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml down
  ```
  Nếu deploy fail trước khi có `release.env`, thay `release.env` bằng `release.next.env` (file staged mà `deploy.sh` để lại).
- **Lỗi schema hay dữ liệu:** **không** chạy `migrate down` trên production. Khôi phục từ backup C4 vào DB rỗng bằng `restore.sh` (CICD.md, §11 CLAUDE.md).
- **Từ release thứ hai trở đi:**
  ```bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
  ```
