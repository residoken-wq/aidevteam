# Runbook vận hành sự cố & khôi phục (P7-07)

> **Trạng thái:** `Đang áp dụng` · Tài liệu điều phối vận hành cho Owner (`residoken-wq`) và người vận hành trên VPS.
> **Quy tắc cứng (`CLAUDE.md` §2):**
> - **RPO / RTO (`D-2026-12-21-07`, PR #323):** **RPO 24 giờ / RTO 4 giờ** (backup hằng đêm; lịch backup do người vận hành đặt trên VPS). Nếu thời gian khôi phục sự cố vượt quá **4 giờ**, coi là **vi phạm RTO** và bắt buộc lập postmortem (`POSTMORTEM_TEMPLATE.md` / `pnpm release:postmortem`). Thời gian đo được trong diễn tập cục bộ ghi ở [DR_DRILL_REPORT.md](../reports/DR_DRILL_REPORT.md).
> - Không chạy `migrate down` trên production; lỗi dữ liệu phải restore vào DB mới, rỗng.
> - **Teams / chat / email không phải kênh duyệt** (`chat_or_notification_is_approval: false`). Duyệt chỉ hợp lệ qua comment `/approve-production <digest>` hoặc `/approve-uat <digest>` trên PR manifest từ GitHub user ID hợp lệ (`228839459`).
> - Không tự ý sửa `app.env`, `.pgpass`, hoặc in giá trị secret/payload outbox ra log, chat, issue.

- **Xem thêm:** [PROJECT_ONBOARDING.md](./PROJECT_ONBOARDING.md) — hướng dẫn đưa một project thật vào Control Center (OPS-04).

---

## 1. Bảng thang báo động (Escalation Matrix)

| Mức độ | Phạm vi | Kênh & quy trình xử lý | Ai quyết định & duyệt | Vai trò của Email / Thông báo |
|---|---|---|---|---|
| **SEV1 / SEV2** | Mất dịch vụ production, hỏng/mất dữ liệu, sự cố bảo mật/lộ secret, hoặc suy giảm nghiêm trọng cần vá khẩn | Mở **hotfix riêng** (`admin release hotfix open`), nhánh `hotfix/<incident_id>-<slug>`, không chờ release train (`RELEASE_POLICY.md` §7) | **Owner (`residoken-wq`)** duyệt riêng từng hotfix trên PR manifest hotfix (`/approve-production <digest>`) | **Chỉ để báo tin** (`notification_outbox`: `hotfix_opened`). Email/Teams/chat **không** phải kênh duyệt; lỗi gửi email không làm thay đổi `hotfixes.state` hay tạo approval |
| **SEV3 / SEV4** | Lỗi không khẩn cấp, suy giảm nhỏ có workaround, cải tiến vận hành | Tạo **task thường**, gom vào **release train hằng ngày lúc `14:00`** (`Asia/Ho_Chi_Minh`, tối đa 1 lô/project/ngày) | **Owner (`residoken-wq`)** duyệt manifest của lô release train | **Chỉ để báo tin** (`release_approval_recorded` / `release_approval_rejected` nếu bật verify) |

---

## 2. Xử lý theo tình huống

### 2.1. API / Web không lên (`/health/ready` ≠ 200)

- **Dấu hiệu:** `GET /health/ready` trả `503` (`"status": "unavailable"`) hoặc timeout; `GET /health/live` không trả `200`; `smoke.sh` báo `FAIL api-live` / `api-ready` / `web-root` / `public-root`; người dùng nhận lỗi `502`/`504` qua NPM (`192.168.250.10`).
- **Cách xác nhận (chỉ đọc):**
  ```bash
  sudo /opt/aidevteam/smoke.sh --api-url http://127.0.0.1:3001 --web-url http://192.168.250.40:3301 --public-url https://aicenter.conix.cloud
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 api web
  ```
  *(Nếu vừa deploy, xem `$DEPLOY_DIR/evidence/<UTC>/result.txt` và `steps.log`; không chạy `docker inspect` hoặc `env`.)*
- **Ai quyết định:** Người vận hành thu thập bằng chứng và kiểm tra dịch vụ; **Owner** quyết định rollback release hoặc mở hotfix SEV1/SEV2 nếu dịch vụ ngừng kéo dài.
- **Bước xử lý:**
  1. Chạy `sudo /opt/aidevteam/collect-evidence.sh` **trước** khi khởi động lại stack.
  2. Kiểm tra `/health/ready` phân biệt `checks.database` vs `checks.migrations`:
     - Nếu thiếu migration: kiểm tra trạng thái migration (chỉ đọc `cli.js status`) và thực hiện bước migrate theo quy trình release nếu đã được duyệt.
     - Nếu vừa deploy lỗi: rollback container theo `POST_DEPLOY_RUNBOOK.md` (`deploy.sh --rollback --health-url ...`).
     - Nếu DB cục bộ/VPS không phản hồi: kiểm tra dịch vụ PostgreSQL trên VPS (`192.168.250.40`), dung lượng đĩa và kết nối nội bộ (`172.30.250.0/24`).
  3. Chạy lại `smoke.sh` xác nhận `PASS`.
- **Bằng chứng cần giữ:** Thư mục đầu ra của `collect-evidence.sh`, output `smoke.sh`, `$DEPLOY_DIR/evidence/<UTC>/` (nếu phát sinh lúc deploy).
- **Liên kết chi tiết:** [POST_DEPLOY_RUNBOOK.md](./POST_DEPLOY_RUNBOOK.md), [RELEASE_AUTOMATION.md](./RELEASE_AUTOMATION.md) §5–§6, [CICD.md](./CICD.md) §3.4.

---

### 2.2. DB hỏng hoặc mất dữ liệu

- **Dấu hiệu:** Lỗi schema/dữ liệu sau migration hoặc thao tác sai; truy vấn lỗi toàn cục; bảng mất dữ liệu; `/health/ready` trả `unavailable` do `migrations`/`database`.
- **Cách xác nhận (chỉ đọc):**
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/health/ready
  ls -lh /var/backups/aidevteam/
  # Kiểm tra schema_migrations (chỉ đọc, không sửa)
  psql -w -X -c "SELECT max(version) AS max_version, count(*) AS total_migrations FROM schema_migrations;"
  ```
- **Ai quyết định:** Luôn coi là **SEV1** nếu mất/sai dữ liệu production. **Owner (`residoken-wq`)** duyệt chuyển `DATABASE_URL` sang DB đã restore và duyệt mọi hotfix liên quan.
- **Bước xử lý:**
  1. Thu thập bằng chứng trước (`sudo /opt/aidevteam/collect-evidence.sh`) và mở hotfix **SEV1** (`admin release hotfix open`).
  2. **Tuyệt đối không** chạy `migrate down` trên production.
  3. Tạo một DB mới **rỗng** và restore bản backup sạch gần nhất theo đúng hướng dẫn trong `BACKUP_RESTORE.md` §4 (`deploy/restore.sh --file ... --target-db <db_mới> --yes`).
  4. Kiểm tra lại số dòng các bảng chính, `schema_migrations`, và trigger append-only trên DB vừa restore.
  5. Khi **Owner** phê duyệt: cập nhật `DATABASE_URL` trong `/etc/aidevteam/app.env` sang DB mới, khởi động lại stack, chạy `smoke.sh`.
  6. Sinh bản nháp postmortem (`pnpm release:postmortem`) và đóng hotfix ở bước `INCIDENT_POSTMORTEM`. Nếu tổng thời gian khôi phục vượt **4 giờ**, ghi nhận là **vi phạm RTO** (`D-2026-12-21-07`) trong postmortem.
- **Bằng chứng cần giữ:** Thư mục `collect-evidence.sh`, tên file backup + `.sha256` đã dùng, log `restore.sh`, kết quả kiểm đếm sau restore, biên bản postmortem.
- **Liên kết chi tiết:** [BACKUP_RESTORE.md](./BACKUP_RESTORE.md) §3–§4, [POST_DEPLOY_RUNBOOK.md](./POST_DEPLOY_RUNBOOK.md) (tình huống 4), [DR_DRILL_REPORT.md](../reports/DR_DRILL_REPORT.md).

---

### 2.3. Mất VPS (dựng lại từ image GHCR + backup ngoài VPS)

- **Dấu hiệu:** VPS `192.168.250.40` không truy cập được qua SSH/LAN/HTTPS, lỗi phần cứng/VM không thể khởi động lại, hoặc ổ đĩa VPS bị mất toàn bộ.
- **Cách xác nhận (chỉ đọc / từ ngoài VPS):**
  - Ping / kiểm tra cổng LAN tới `192.168.250.40` (từ Máy 1 hoặc NPM `192.168.250.10`).
  - Kiểm tra endpoint công khai `https://aicenter.conix.cloud/health/ready` và nhật ký kéo backup trên Máy 1 (`$env:USERPROFILE\aidevteam-offsite.log` + thư mục Google Drive `aidevteam-backup`).
- **Ai quyết định:** **Owner (`residoken-wq`)** quyết định tuyên bố thảm hoạ mất VPS, cấp hạ tầng VPS mới, giải mã backup bằng private key `age` offline, và duyệt cấu hình/khởi chạy production.
- **Bước xử lý (tổng quan — các bước dựng VPS mới từ đầu hiện ở trạng thái `UNVERIFIED` vì chưa diễn tập trên VPS mới):**
  1. **Mở sự cố SEV1** và kiểm kê bản backup `.dump.age` mới nhất trên Google Drive / Máy 1 (`BACKUP_OFFSITE.md`).
  2. **Chuẩn bị VPS mới (`UNVERIFIED`):** cài OS, Docker Engine + Compose, PostgreSQL server **cùng major version** với bản backup (`deploy/backup.sh` / `restore.sh` chặn khác major; hiện test trên PG 16, phiên bản VPS cũ ghi `CHƯA GHI` trong `ENVIRONMENT_INVENTORY.md`), và cấu hình firewall `DOCKER-USER` chỉ cho NPM (`CICD.md` §3.4 — `CHƯA CHẠY` trước đây).
  3. **Khôi phục cấu hình & secret trên VPS mới (`CHƯA CẤU HÌNH` bản sao tự động):** Owner tạo lại `/opt/aidevteam/` (từ repo `main`), `/opt/aidevteam/host.env`, `/etc/aidevteam/app.env` (OAuth secret, GitHub App key, `DATABASE_URL`, `TRUSTED_PROXY_IPS`), `/etc/aidevteam/smtp-password` (`NOTIFICATIONS.md`), `/root/.pgpass` và cron backup (`ENVIRONMENT_INVENTORY.md` §4).
  4. **Đăng nhập GHCR và pull image theo digest:** Owner dùng classic PAT `read:packages` (`D-2026-12-02-04`) đăng nhập `docker login ghcr.io --password-stdin`, lấy đúng `IMAGE_API` / `IMAGE_WEB` dạng `@sha256:...` từ release manifest gần nhất đã được duyệt trong `docs/releases/`. *(Nếu nghi VPS cũ bị xâm phạm, phải thu hồi PAT cũ trước.)*
  5. **Giải mã backup ngoài VPS và restore:** trên máy có `age` và quyền truy cập bảo mật, Owner dùng private key `age` offline giải mã file `.dump.age` → `.dump` (`BACKUP_OFFSITE.md` B7), tạo DB mới rỗng trên VPS mới, chạy `deploy/restore.sh --file ... --target-db <db> --yes`, rồi **xoá ngay** file key tạm và `.dump` bản rõ trên máy trung gian.
  6. **Khởi chạy và xác minh:** chạy `deploy/deploy.sh` với đúng digest đã duyệt, cập nhật IP đích trên NPM (`192.168.250.10`) nếu IP LAN VPS thay đổi (`UNVERIFIED`), chạy `smoke.sh` (kể cả `--public-url`) và kiểm tra `/health/ready` = 200.
  7. **RPO / RTO (`D-2026-12-21-07`, PR #323):** **RPO 24 giờ / RTO 4 giờ** (backup hằng đêm). Nếu thời gian khôi phục thực tế vượt quá **4 giờ**, ghi nhận là **vi phạm RTO** và bắt buộc lập postmortem (`pnpm release:postmortem`). Tham khảo số đo diễn tập cục bộ trong `DR_DRILL_REPORT.md`.
- **Bằng chứng cần giữ:** Tên file `.dump.age` và SHA-256 bản `.dump` đã giải mã, log `restore.sh`, `IMAGE_API` / `IMAGE_WEB` digest đã khôi phục, output `smoke.sh`, thời gian khôi phục thực tế, postmortem SEV1.
- **Liên kết chi tiết:** [BACKUP_OFFSITE.md](./BACKUP_OFFSITE.md), [BACKUP_RESTORE.md](./BACKUP_RESTORE.md), [CICD.md](./CICD.md) §3.2–§3.4, [ENVIRONMENT_INVENTORY.md](../reports/ENVIRONMENT_INVENTORY.md), [DR_DRILL_REPORT.md](../reports/DR_DRILL_REPORT.md).

---

### 2.4. Run kẹt hoặc worker mất heartbeat

- **Dấu hiệu:**
  - Màn hình `/agents/monitor` hoặc `GET /agents/monitor` báo worker mất kết nối (`stale` / không heartbeat quá `agentMonitorStaleMs`), hoặc `GET /metrics/runs?window=24h|7d` báo `stuck.running_unconfirmed > 0` hay `backlog.due` tăng bất thường, hoặc alert `running_unconfirmed_above` / `queued_max_age_ms` chuyển `firing` (nếu đã cấu hình `RUN_ALERT_*`).
- **Cách xác nhận (chỉ đọc):**
  - Qua API (session đã đăng nhập có quyền `agent:read` / `dashboard:read`): `GET /agents/monitor`, `GET /metrics/runs?window=24h`.
  - Trên VPS (chỉ đọc container và DB; **không** đọc `agent_runs.log` / `output_summary` / `claim_token` như chỉ dẫn):
    ```bash
    sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
    sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 api
    psql -w -X -c "SELECT id, status, attempt, queued_at, started_at, lease_expires_at FROM agent_runs WHERE status IN ('QUEUED', 'RUNNING') ORDER BY queued_at ASC LIMIT 50;"
    psql -w -X -c "SELECT id, worker_id, last_heartbeat_at, stopped_at FROM worker_instances WHERE stopped_at IS NULL ORDER BY last_heartbeat_at ASC LIMIT 50;"
    ```
- **Ai quyết định:** Người vận hành có thể hủy run kẹt hoặc khởi động lại tiến trình worker theo quy trình; **Owner** quyết định nếu lỗi do hạ tầng/DB hoặc cần phát hành bản vá (SEV2/SEV3).
- **Bước xử lý:**
  1. Thu thập snapshot log qua `collect-evidence.sh` (nếu sự cố kéo dài).
  2. Kiểm tra dịch vụ worker: nếu worker chạy trong container riêng hoặc trong `api`, xem log để phân biệt mất DB connection vs crash tiến trình.
  3. Run mất lease sẽ được cơ chế reap lease hết hạn chuyển `INTERRUPTED` và tự động retry tối đa 3 lần (backoff 30s → 2m → 10m; circuit breaker mở sau 5 lỗi retry liên tiếp trong 10 phút, đánh dấu `dead_letter` với lý do `circuit_open`).
  4. Với run kẹt ở trạng thái `QUEUED`/`RUNNING` cần dừng ngay, hủy run thông qua UI/API (tạo audit trail chuẩn); không sửa tay trạng thái `agent_runs` trong DB trừ khi có phê duyệt sự cố của Owner.
  5. Theo dõi lại `/agents/monitor` và `/metrics/runs` cho tới khi `running_unconfirmed = 0`.
- **Bằng chứng cần giữ:** Output `/metrics/runs`, `/agents/monitor` (JSON hoặc ảnh chụp), truy vấn chỉ đọc trạng thái `agent_runs` / `worker_instances`, log container.
- **Liên kết chi tiết:** [RUN_METRICS.md](./RUN_METRICS.md), [DECISION_LOG.md](../governance/DECISION_LOG.md) (`D-2026-11-30-03`, `D-2026-11-30-06`, `D-2026-11-30-07`).

---

### 2.5. Notifier không gửi email

- **Dấu hiệu:** Không nhận được email thông báo khi có `hotfix_opened` hoặc `release_approval_recorded` / `release_approval_rejected`; log `notifier` báo `notifier idle: email disabled`, lỗi kết nối SMTP, hoặc vòng restart; bảng `notification_outbox` có dòng `pending` quá `next_attempt_at` hoặc đã chuyển `failed` (`attempts = 5`).
- **Cách xác nhận (truy vấn chỉ đọc — TUYỆT ĐỐI KHÔNG in cột `payload` hay đọc `smtp-password`):**
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 notifier
  # Chỉ đọc trạng thái outbox — KHÔNG SELECT payload
  psql -w -X -c "SELECT id, channel, event_kind, state, attempts, next_attempt_at, lease_until, last_error_code, created_at, sent_at FROM notification_outbox WHERE state IN ('pending', 'sending', 'failed') ORDER BY created_at DESC LIMIT 50;"
  # Đối chiếu audit gửi/lỗi (không chứa địa chỉ email)
  psql -w -X -c "SELECT id, action, target_id, occurred_at, metadata->>'event_kind' AS event_kind, metadata->>'attempts' AS attempts, metadata->>'error_code' AS error_code FROM audit_events WHERE action IN ('notification.email_sent', 'notification.email_failed') ORDER BY occurred_at DESC LIMIT 30;"
  ```
- **Ai quyết định:**
  - Người vận hành có thể chạy `collect-evidence.sh` hoặc `stop notifier` nếu `notifier` lặp restart sau rollback image cũ (`POST_DEPLOY_RUNBOOK.md` §2.5).
  - **Owner (`residoken-wq`)** kiểm tra/cập nhật cấu hình SMTP (`app.env`, `/etc/aidevteam/smtp-password`) và quyết định bật/tắt `RELEASE_APPROVAL_VERIFY_ENABLED` (bắt buộc giữ nguyên quy tắc `O-08`: khi bật verify thì email phải hoạt động, **không** tắt fail-closed để chạy chui).
- **Bước xử lý:**
  1. Giữ bằng chứng bằng `sudo /opt/aidevteam/collect-evidence.sh`.
  2. Kiểm tra `last_error_code` và log `notifier`:
     - Nếu `notifier idle: email disabled`: `NOTIFICATION_EMAIL_ENABLED` đang là `false`.
     - Nếu lỗi khởi động thiếu biến / đọc mật khẩu: kiểm tra tên biến lỗi trong log (không echo secret), đối chiếu `/etc/aidevteam/smtp-password` (mode `600`, owner `1000:1000`) và `SMTP_PASSWORD_HOST_FILE` trong `/opt/aidevteam/host.env` theo `NOTIFICATIONS.md`.
     - Nếu lỗi SMTP tạm thời (`ETIMEDOUT`, `ECONNREFUSED`...): `NotificationOutboxService` tự retry với backoff (tối đa 5 lần). Nếu đã chuyển `failed` (5 lần), xử lý xong nguyên nhân SMTP với Owner rồi đánh giá việc tạo thông báo lại / mở kiểm tra sự cố (lưu ý: `notification_outbox` bảo vệ `id`, `payload`, `event_kind` bất biến).
  3. **Không tự duyệt thay:** Trong lúc email lỗi hoặc Owner không phản hồi, mọi hotfix/release đứng yên ở trạng thái hiện tại (`owner_absence.alternate_approver: null`).
- **Bằng chứng cần giữ:** `collect-evidence.sh` (`notifier.log`, `compose-ps.txt`), bảng kết quả truy vấn `notification_outbox` (không `payload`) và `audit_events`.
- **Liên kết chi tiết:** [NOTIFICATIONS.md](./NOTIFICATIONS.md), [POST_DEPLOY_RUNBOOK.md](./POST_DEPLOY_RUNBOOK.md) (tình huống 5), [RELEASE_POLICY.md](./RELEASE_POLICY.md) §4, §8.

---

### 2.6. Release lỗi sau deploy

- **Dấu hiệu:** `deploy/release.sh` dừng ở bước `6_deploy` (`DEPLOY_FAILED`) hoặc `7_smoke` (`SMOKE_FAILED`), hoặc Owner từ chối UAT trên production sau deploy (`uat_signed_off` fail), hoặc dịch vụ phát sinh lỗi nghiêm trọng ngay sau khi lên bản mới.
- **Cách xác nhận (chỉ đọc):**
  - Đọc `$DEPLOY_DIR/evidence/<UTC>/result.txt` và `steps.log`.
  - Chạy `sudo /opt/aidevteam/collect-evidence.sh` và `sudo /opt/aidevteam/smoke.sh ...`.
- **Ai quyết định:**
  - Container auto-rollback ở bước 6: tự động bởi `deploy.sh`.
  - Rollback thủ công khi `SMOKE_FAILED` hoặc UAT fail, hoặc mở hotfix **SEV1/SEV2**: **Owner (`residoken-wq`)**.
- **Bước xử lý:** Thực hiện đúng quy trình trong [POST_DEPLOY_RUNBOOK.md](./POST_DEPLOY_RUNBOOK.md) (§1–§3: giữ bằng chứng nguyên vẹn, rollback container `--rollback`, **không** `migrate down`, sinh nháp postmortem bằng `pnpm release:postmortem`).
- **Bằng chứng cần giữ:** `$DEPLOY_DIR/evidence/<UTC>/`, thư mục `collect-evidence.sh`, output `smoke.sh`, ghi chú UAT trên PR manifest, file postmortem.
- **Liên kết chi tiết:** [POST_DEPLOY_RUNBOOK.md](./POST_DEPLOY_RUNBOOK.md), [POSTMORTEM_TEMPLATE.md](./POSTMORTEM_TEMPLATE.md), [RELEASE_AUTOMATION.md](./RELEASE_AUTOMATION.md) §5–§6.

---

### 2.7. Nghi lộ secret

- **Dấu hiệu:**
  - `gitleaks` trên CI hoặc local báo phát hiện secret/token trong commit/PR;
  - Nghi lộ `GITHUB_OAUTH_CLIENT_SECRET`, GitHub App private key (`.pem`) / `GITHUB_WEBHOOK_SECRET`, classic PAT `read:packages` (`D-2026-12-02-04`), SMTP password (`/etc/aidevteam/smtp-password`), DB password (`.pgpass` / `app.env`), hoặc `age` private key (`BACKUP_OFFSITE.md`);
  - Hoặc nhận email cảnh báo `release_approval_recorded` kèm thông điệp *"Nếu bạn không thực hiện lệnh này, hãy coi là sự cố bảo mật"*.
- **Cách xác nhận (chỉ đọc — không in lại giá trị nghi lộ):**
  - Kiểm tra log CI `gitleaks` (chỉ đọc fingerprint/commit/file bị gắn cờ).
  - Truy vấn chỉ đọc `audit_events` các hành động nhạy cảm gần nhất (`auth.*`, `admin.*`, `release.*`, `secret*`):
    ```bash
    psql -w -X -c "SELECT id, org_id, actor_github_user_id, action, target_type, target_id, occurred_at FROM audit_events ORDER BY occurred_at DESC LIMIT 100;"
    ```
  - Chạy `sudo /opt/aidevteam/collect-evidence.sh` (tự lọc `PASSWORD|SECRET|TOKEN|KEY`).
- **Ai quyết định:** **Owner (`residoken-wq`)** chịu trách nhiệm thu hồi / rotate mọi credential và quyết định tạm dừng hệ thống / mở hotfix **SEV1**.
- **Bước xử lý:**
  1. **Cô lập & chặn ngay (SEV1):** Nếu nghi tài khoản GitHub Owner hoặc lệnh `/approve-*` bị giả mạo, dừng mọi thao tác deploy; nếu nghi lộ phiên người dùng, dùng `allowlist-cli.js remove <github_user_id>` (thu hồi session) hoặc restart stack sau khi rotate session/OAuth secret.
  2. **Thu hồi & rotate (Owner thực hiện ngoài repo):**
     - GitHub OAuth Client Secret / GitHub App private key / Webhook secret / classic PAT `read:packages`: thu hồi ngay trên GitHub Settings, sinh secret mới, cập nhật `/etc/aidevteam/app.env` trên VPS (và `docker login ghcr.io --password-stdin` cho PAT mới).
     - Mật khẩu DB / SMTP: đổi mật khẩu phía DB/SMTP, cập nhật `.pgpass` / `/etc/aidevteam/app.env` / `/etc/aidevteam/smtp-password` (mode `600`).
     - Private key `age` (`BACKUP_OFFSITE.md`): tạo cặp key mới, cập nhật `/etc/aidevteam/backup-age-recipients.txt`, mã hoá lại bản backup hiện có và xử lý bản lưu trên Drive.
     - Nếu secret lỡ commit vào git: **không** tự ý force-push `main` khi chưa có quyết định của Owner; giữ bằng chứng, rotate secret trước (coi giá trị cũ đã bị lộ vĩnh viễn), sau đó Owner quyết định việc dọn lịch sử git.
  3. **Khởi động lại dịch vụ** sau khi nạp secret mới và kiểm tra `smoke.sh`.
  4. **Postmortem:** chạy `pnpm release:postmortem` và hoàn tất báo cáo sự cố theo `POSTMORTEM_TEMPLATE.md` (không đưa secret cũ/mới vào báo cáo).
- **Bằng chứng cần giữ:** Kết quả `gitleaks`, danh sách `audit_events` liên quan, mốc UTC thu hồi/rotate của từng credential (không lưu giá trị secret), snapshot `collect-evidence.sh`, postmortem.
- **Liên kết chi tiết:** [THREAT_MODEL.md](./THREAT_MODEL.md), [AUTH_SETUP.md](./AUTH_SETUP.md), [GITHUB_APP.md](./GITHUB_APP.md) §5, [BACKUP_OFFSITE.md](./BACKUP_OFFSITE.md) §2, [NOTIFICATIONS.md](./NOTIFICATIONS.md), [POSTMORTEM_TEMPLATE.md](./POSTMORTEM_TEMPLATE.md).

---

### 2.8. Owner vắng

- **Dấu hiệu:** Có lô release train hoặc hotfix SEV1/SEV2 đang ở trạng thái chờ duyệt (`AWAITING_OWNER_APPROVAL` / `AWAITING_SEPARATE_OWNER_APPROVAL`) hoặc cần phê duyệt production (`DATABASE_URL` đổi sang DB restore, rotate secret, rollback UAT) nhưng Owner (`residoken-wq`, GitHub ID `228839459`) không phản hồi.
- **Cách xác nhận (chỉ đọc):**
  - Kiểm tra cấu hình hiệu lực trong `policies/approval-policy.yaml`: `owner_absence.alternate_approver: null`.
  - Kiểm tra trạng thái hotfix / train (chỉ đọc):
    ```bash
    node packages/db/dist/admin-cli.js release hotfix list <org_slug> <project_slug>
    node packages/db/dist/admin-cli.js release train list <org_slug> <project_slug>
    ```
- **Ai quyết định:** Chỉ **Owner (`residoken-wq`)**. Khi Owner vắng: **không có người duyệt thay**.
- **Bước xử lý:**
  1. **Dừng chờ (fail closed):** Hệ thống giữ nguyên trạng thái hiện tại. Không ai (operator, AI, Claude, bot) được phép tự duyệt, giả lập `/approve-*`, dùng `--manual-approval` không có comment PR của Owner, hoặc thay đổi `allowed_approver_user_ids`.
  2. **Không dùng kênh thay thế:** Teams / chat / email chỉ để báo tin, **không** được coi là phê duyệt.
  3. **Giảm thiểu tác động trong lúc chờ (nếu dịch vụ đang lỗi):**
     - Chỉ áp dụng các biện pháp bảo vệ không thay đổi quyết định release đã định nghĩa (ví dụ: `deploy.sh` tự động auto-rollback container khi health fail bước 6; thu thập bằng chứng bằng `collect-evidence.sh`; dừng vòng restart của `notifier` nếu lỗi sau rollback image cũ theo `POST_DEPLOY_RUNBOOK.md`).
  4. Ghi nhận thời gian chờ vào báo cáo sự cố / nhật ký vận hành để Owner xử lý ngay khi quay lại.
- **Bằng chứng cần giữ:** Thời điểm mở yêu cầu/hotfix, log gửi thông báo (nếu có), trạng thái `hotfixes` / `release_trains` giữ nguyên, log các bước bảo vệ đọc/thu thập bằng chứng đã thực hiện.
- **Liên kết chi tiết:** [RELEASE_POLICY.md](./RELEASE_POLICY.md) §3–§4, §7, §9, `policies/approval-policy.yaml` (`owner_absence`), [NOTIFICATIONS.md](./NOTIFICATIONS.md).

---

## 3. Sinh bản nháp Release Notes / Changelog (P9-02A)

- **Mục đích:** Tạo bản nháp release notes gắn đúng `release_version`, `target_sha`, digest image `api`/`web`, và `pipeline_run_id` trực tiếp từ `manifest.json` đã kiểm chứng. Script chạy thuần cục bộ (không gọi mạng, không dùng AI/LLM), không ghi đè file đã tồn tại (`exit 1`), và escape mọi văn bản từ PR.
- **Cách dùng:**
  ```bash
  # Bản nháp nội bộ (đầy đủ nhóm Conventional Commit + link PR + danh sách migration)
  pnpm release:notes --manifest docs/releases/<version>/manifest.json --out docs/releases/<version>/RELEASE_NOTES_INTERNAL.md --audience internal

  # Bản nháp cho người dùng cuối (chỉ feat/fix/perf; bỏ số PR, link nội bộ, tên nhánh, mã task)
  pnpm release:notes --manifest docs/releases/<version>/manifest.json --out docs/releases/<version>/RELEASE_NOTES.md --audience end-user
  ```
  - Nếu manifest không hợp lệ hoặc thiếu/sai `target_sha` (40 hex) hoặc digest image (`@sha256:...`), lệnh thoát mã `2` và không ghi file.
  - Có thể truyền thêm `--prs <file.json>` (metadata PR cục bộ), `--repo <owner/repo>`, hoặc `--json`.
- **Nhắc nhở bắt buộc:** Mọi file sinh ra đều mang trạng thái **`DRAFT — chưa được duyệt`**. **Bản nháp phải được người duyệt (Owner / người phụ trách phát hành) kiểm tra và phê duyệt nội dung trước khi công bố hoặc gửi ra ngoài; bản nháp tự động không thay thế approval release.**
- **Mẫu tham khảo:** [docs/templates/release-notes/README.md](../templates/release-notes/README.md).

## 4. Header bảo mật của API & Reverse Proxy (FIX-03)

Để phòng thủ nhiều lớp, `apps/api` tự gắn bộ header bảo mật cơ bản (`apps/api/src/security-headers.ts`, đăng ký **trước** mọi middleware khác trong `apps/api/src/bootstrap.ts`) cho **mọi** response của API (`200`, `3xx`, `4xx`, `5xx`, `404`, lỗi body parser `400`/`413`, `/health/*`, `/webhooks/github`, `/support/embed/*`):

| Header | Giá trị do API gắn | Ghi chú |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Chặn MIME sniffing |
| `X-Frame-Options` | `DENY` | API chỉ trả JSON/redirect, không nhúng iframe |
| `Referrer-Policy` | `no-referrer` | Không rò URL/query API qua `Referer` |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` | Chặt tối đa cho API không phục vụ HTML |
| `Cross-Origin-Resource-Policy` | `same-origin` | Chặn nhúng tài nguyên cross-origin |
| `Cache-Control` | `no-store` *(mặc định)* | Chỉ gắn khi route chưa tự đặt `Cache-Control` (không ghi đè header của route) |

- **Không gắn `Strict-Transport-Security` (HSTS) ở API:** TLS kết thúc tại reverse proxy (Nginx Proxy Manager / NPM), trong khi API lắng nghe HTTP nội bộ. HSTS chỉ được phép phát ra từ tầng reverse proxy trên kết nối HTTPS công khai.
- **Khi reverse proxy gắn trùng header:** NPM có thể vẫn gắn các header bảo mật ở tầng proxy (ví dụ để bảo vệ cả các trang lỗi `502`/`504` do proxy tự trả hoặc rewrite lỗi). Giá trị cấu hình ở proxy cho các route `/api/*` **phải giống hệt** các giá trị trên của API (hoặc dùng cấu hình proxy thay thế đồng nhất, tránh trả hai giá trị mâu thuẫn nhau khiến trình duyệt áp dụng chính sách sai lệch hoặc bị suy yếu).

## 5. Truy vết request bằng X-Request-Id (OBS-1)

Mọi response từ `apps/api` (kể cả `4xx`/`5xx`, `413`, `415`, webhook, `/llm-proxy` và khi đi qua proxy `/api/*`, `/auth/*` của web) luôn trả header `X-Request-Id` là `UUID` do server sinh. Header `X-Request-Id` từ trình duyệt/client bị bỏ qua ở cả tầng proxy web lẫn API.

1. **Lấy `X-Request-Id` từ trình duyệt:** mở **DevTools → Network** → chọn request cần tra cứu → mục **Response Headers** → sao chép giá trị `X-Request-Id`.
2. **Tìm trong log container `api`:**
   ```bash
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api | grep -F "<request-id>"
   ```
   Các dòng log phát sinh trong request có tiền tố `[req:<request-id>]` và kết thúc bằng một dòng `METHOD ROUTE STATUS MSms` (`aborted` nếu client ngắt sớm; không log route `/health/*`, query string hay secret).
3. **Tìm trong bảng `audit_events` (truy vấn chỉ đọc):**
   ```bash
   psql -w -X -c "SELECT id, org_id, actor_github_user_id, action, target_type, target_id, occurred_at FROM audit_events WHERE request_id = '<request-id>' ORDER BY id ASC;"
   ```
   *(Lưu ý: `GET /audit/*` vẫn không trả cột `request_id` ra API; một số luồng riêng như `auth/*` hoặc `github.webhook_*` có thể ghi `request_id` riêng của luồng đó.)*
