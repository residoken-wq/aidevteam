# Thông báo Email (P6-10 / O-08 / R-11)

## Nguyên tắc bảo mật và policy

- **Kênh thông báo:** Email (quyết định Owner `D-2026-12-06-01`), **chỉ dùng để báo tin** (`chat_or_notification_is_approval: false`).
- **Không bao giờ ghi approval hay chuyển trạng thái hotfix:** Module `apps/api/src/notifications/**` không import hay ghi vào `release_approvals`, `release_approval_verifications`, `hotfixes` hoặc `hotfix_events`. Email không chứa link/nút hành động ghi quyết định.
- **Điều kiện trước xác minh tự động (O-08):** Khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`, cả `api` và `worker` bắt buộc `NOTIFICATION_EMAIL_ENABLED=true` và cấu hình SMTP hợp lệ (fail closed khi khởi động).
- **Owner vắng mặt (`owner_absence.alternate_approver: null`):** Khi gửi email lỗi hoặc không có ai phản hồi, release/hotfix **đứng yên ở trạng thái hiện tại** (không có code tự duyệt, không chuyển trạng thái thay thế).

## Dependency

- `nodemailer@10.6.3` (license `MIT-0`, thêm trong `apps/api/package.json`) và `@types/nodemailer@8.0.2` (license `MIT`, `devDependencies`).
- Chỉ sử dụng SMTP transport theo tài liệu chính thức https://nodemailer.com/smtp/ .
- Lý do chọn: thư viện SMTP chuẩn cho Node.js với cấu hình TLS tường minh (`secure`, `requireTLS`, `ignoreTLS: false`, `tls.minVersion: 'TLSv1.2'`) và không kéo thêm dịch vụ ngoài.

## Cấu hình (tắt mặc định)

Tất cả biến đều tắt mặc định (`NOTIFICATION_EMAIL_ENABLED=false`). Khi bật mà thiếu bất kỳ biến bắt buộc nào, `worker` (và `api` khi bật verify) từ chối khởi động và chỉ in tên biến thiếu (không echo giá trị secret hay địa chỉ email).

| Biến | Bắt buộc khi bật | Ghi chú |
|---|---|---|
| `NOTIFICATION_EMAIL_ENABLED` | Có | `true` hoặc `false` (mặc định `false`). Bắt buộc `true` nếu `RELEASE_APPROVAL_VERIFY_ENABLED=true`. |
| `SMTP_HOST` | Có | Hostname hoặc IP máy chủ SMTP. |
| `SMTP_PORT` | Có | Cổng TCP (`1..65535`, thường `465` cho implicit TLS hoặc `587` cho STARTTLS). |
| `SMTP_SECURE` | Có | `true` = TLS ngay từ đầu (SMTPS); `false` = bắt buộc nâng cấp STARTTLS (`requireTLS: true`). Cấm gửi không mã hoá (`SMTP_IGNORE_TLS=true` hoặc `SMTP_REQUIRE_TLS=false` bị từ chối). |
| `SMTP_USER` | Có | Tài khoản đăng nhập SMTP. |
| `SMTP_PASSWORD_FILE` | Có | Đường dẫn tới file mode `600` chứa mật khẩu SMTP. Biến `SMTP_PASSWORD` trực tiếp bị cấm. |
| `NOTIFICATION_EMAIL_FROM` | Có | Một địa chỉ email người gửi hợp lệ. |
| `NOTIFICATION_EMAIL_TO` | Có | Danh sách 1–3 địa chỉ email người nhận, phân tách bằng dấu phẩy. |

## Outbox và Worker (`0035_notification_outbox`)

1. **Bảng `notification_outbox`:**
   - `channel`: chỉ `'email'`.
   - `event_kind`: `'release_approval_recorded' | 'release_approval_rejected' | 'hotfix_opened'`.
   - `payload` (`jsonb`): chỉ chứa ID số, `digest`, `environment`, URL comment/PR, `incident_id`, `severity`, lý do từ chối và `occurred_at` UTC. Trigger & CHECK chặn `DELETE`/`TRUNCATE`, chặn `UPDATE` các cột định danh/`event_kind`/`payload`, và từ chối các khoá nhạy cảm (`body`, `email`, `token`, `password`, `secret`).
2. **Ghi outbox cùng transaction:**
   - `ApprovalVerifyService`: enqueue `release_approval_recorded` hoặc `release_approval_rejected` qua `OutboxApprovalNotificationPort` trong cùng transaction với biên nhận/từ chối. Nếu enqueue lỗi, transaction rollback hoàn toàn.
   - `openHotfix` (`admin release hotfix open`): enqueue `hotfix_opened` trong cùng transaction ngay cả khi `NOTIFICATION_EMAIL_ENABLED=false` (để gửi khi worker được bật), và CLI in thêm dòng `notification=queued`.
3. **Worker gửi (`NotificationOutboxService` + `NotificationOutboxLoop`):**
   - Claim hàng `pending` theo thứ tự bằng `FOR UPDATE SKIP LOCKED` + lease 5 phút.
   - Gửi email văn bản thuần với tiêu đề tiền tố `[Control Center] <event_kind>`, câu cố định không trả lời email để duyệt, và cảnh báo sự cố bảo mật riêng cho `release_approval_recorded`.
   - Lỗi gửi sẽ tăng `attempts` và backoff theo cấp số nhân, tối đa 5 lần rồi chuyển sang `failed` (`last_error_code` ngắn, đã redact).
   - Ghi audit `notification.email_sent` hoặc `notification.email_failed` (không ghi địa chỉ email).

## Vận hành trên VPS (service `notifier` — OPS-06)

- **Kiến trúc:** `deploy/compose.yaml` chạy thêm service `notifier` từ cùng image `IMAGE_API` với entrypoint `node dist/notifier-main.js` (`pnpm --filter @aidevteam/api start:notifier`), dùng chung `<<: *hardening` (`read_only: true`, `cap_drop: ALL`, `no-new-privileges:true`, `restart: unless-stopped`), mạng `internal`, **không** mở port và `depends_on: [api]`.
- **Cô lập trách nhiệm:** `notifier-main.ts` chỉ nạp cấu hình email và `DATABASE_URL`, chỉ chạy `NotificationOutboxLoop`; **không** import và không chạy `worker.start()`, agent run, GitHub sync/reconcile, Claude PR review hay approval verify.
- **Chế độ nghỉ khi tắt email:** Khi `NOTIFICATION_EMAIL_ENABLED !== true`, `notifier` log `notifier idle: email disabled` và giữ tiến trình ngủ chờ `SIGTERM`/`SIGINT` (không tự thoát để tránh vòng restart). Khi `SMTP_PASSWORD_HOST_FILE` trong `host.env` để trống hoặc chưa đặt, compose tự gắn `/dev/null:/run/secrets/smtp_password:ro` nên stack vẫn chạy bình thường.

### Các bước Owner cấu hình SMTP trên VPS

> Không ghi giá trị SMTP thật, mật khẩu thật hay địa chỉ cá nhân thật vào repo.

1. **Tạo file mật khẩu SMTP trên VPS** (mode `600`, chủ sở hữu `1000:1000` khớp `USER node` trong image API trừ khi Docker cấu hình `userns-remap` khác):
   ```bash
   sudo install -o 1000 -g 1000 -m 600 /dev/null /etc/aidevteam/smtp-password
   # Ghi mật khẩu SMTP vào /etc/aidevteam/smtp-password bằng trình soạn thảo hoặc stdin, tránh lưu trong shell history
   ```
2. **Khai báo đường dẫn host trong `/opt/aidevteam/host.env`** (xem mẫu `deploy/host.env.example`):
   ```ini
   SMTP_PASSWORD_HOST_FILE=/etc/aidevteam/smtp-password
   ```
3. **Cấu hình biến trong `/etc/aidevteam/app.env`** (mode `600`, chỉ root đọc):
   ```ini
   NOTIFICATION_EMAIL_ENABLED=true
   SMTP_HOST=smtp.example.com
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_USER=notifier@example.com
   SMTP_PASSWORD_FILE=/run/secrets/smtp_password
   NOTIFICATION_EMAIL_FROM=noreply@example.com
   NOTIFICATION_EMAIL_TO=owner@example.com
   ```
   - Dùng `SMTP_PORT=465` + `SMTP_SECURE=true` (implicit TLS) hoặc `SMTP_PORT=587` + `SMTP_SECURE=false` (bắt buộc STARTTLS). `SMTP_PASSWORD_FILE` giữ cố định `/run/secrets/smtp_password` khớp điểm mount trong `deploy/compose.yaml`.
4. **Áp dụng cấu hình:** chạy lại `deploy.sh` / `release.sh` (hoặc `sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d --remove-orphans`).
5. **Kiểm tra và gửi thử:**
   - Kiểm tra log khởi động:
     ```bash
     sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=30 notifier
     ```
     Kỳ vọng thấy `notifier started: notification outbox loop active`. Nếu thiếu biến hoặc `/etc/aidevteam/smtp-password` rỗng/không đọc được, `notifier` fail closed và chỉ in tên biến lỗi.
   - Kiểm tra kết nối & xác thực SMTP (hoặc gửi một email kiểm thử không ghi dữ liệu vào bảng nghiệp vụ) từ trong container `notifier` bằng `nodemailer` với các biến đã nạp sẵn trong container và `/run/secrets/smtp_password` (không truyền mật khẩu trên dòng lệnh).
   - Khi có sự kiện thật (`release_approval_recorded`, `release_approval_rejected`, `hotfix_opened`), xác nhận email đến hộp thư `NOTIFICATION_EMAIL_TO` và đối chiếu `audit_events` (`action = 'notification.email_sent'`).


## Luật cảnh báo run và bản tin hằng ngày (P7-06)

- **Chỉ để báo tin:** Mọi thông báo từ luật và bản tin hằng ngày **chỉ dùng để báo tin** (`chat_or_notification_is_approval: false`). Email không chứa link/nút duyệt hay URL hành động, chỉ ghi tên trang Control Center (ví dụ trang *Số liệu thực thi run*) và câu cố định `"Email này chỉ để báo tin. Không trả lời email để duyệt. Duyệt chỉ qua comment \`/approve-*\` trên PR."`.
- **Microsoft Teams:** `NOT IN SCOPE` (Teams là tuỳ chọn và chưa được cấu hình; kênh duy nhất là email qua `notification_outbox`).
- **Cô lập tiến trình:** Loop đánh giá luật (`NotificationRulesLoop`) chỉ chạy trong service `notifier` khi `NOTIFICATION_EMAIL_ENABLED=true` và `NOTIFICATION_RULES_ENABLED=true`. Không chạy trong `api` hay `worker`.
- **Biến cấu hình (tắt mặc định):**

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `NOTIFICATION_RULES_ENABLED` | `false` | `true` hoặc `false`. Mặc định tắt. |
| `NOTIFICATION_RULES_INTERVAL_MS` | `300000` | Chu kỳ đánh giá (ms), khoảng hợp lệ `60000..3600000`. |
| `NOTIFICATION_DIGEST_TIME_LOCAL` | trống (tắt) | Giờ gửi bản tin hằng ngày theo múi giờ `Asia/Ho_Chi_Minh` (`HH:MM`, ví dụ `08:00`). Sai định dạng khiến `notifier` từ chối khởi động (chỉ in tên biến). |
| `RUN_ALERT_*` | `null` | Dùng chung parser P7-02 (`RUN_ALERT_FAILURE_RATE`, `RUN_ALERT_QUEUE_WAIT_P95_MS`, `RUN_ALERT_QUEUED_MAX_AGE_MS`, `RUN_ALERT_RUNNING_UNCONFIRMED`). Không đặt ngưỡng mặc định; ngưỡng `null` (`not_configured`) không sinh email. |

- **Luật cảnh báo run (`run_alert_firing`):**
  - Mỗi chu kỳ, với từng org chưa lưu trữ (`archived_at IS NULL`), đánh giá metrics cửa sổ `24h` bằng logic `computeRunMetrics` (P7-02). Chỉ luật ở trạng thái `firing` mới enqueue `run_alert_firing`; `ok`, `no_data`, `not_configured` không gửi.
  - **Dedupe (`0037_notification_rules`):** `dedupe_key = "run_alert:<org_id>:<rule>:<YYYY-MM-DD theo Asia/Ho_Chi_Minh>"` được ràng buộc bằng `UNIQUE INDEX` trên `notification_outbox (dedupe_key) WHERE dedupe_key IS NOT NULL` và `ON CONFLICT ... DO NOTHING`. Tối đa **1 email/luật/org/ngày**. Không có cơ chế gửi lại cùng ngày; đây là lựa chọn có chủ đích để tránh spam.
  - **Payload strict:** chỉ chứa `{ org_slug, rule, value, threshold, window: "24h", evaluated_at }`; không chứa `error_code`, tiêu đề task, prompt, log, email hay tên người.
- **Bản tin hằng ngày (`daily_digest`):**
  - Khi giờ địa phương `Asia/Ho_Chi_Minh` đã tới hoặc vượt qua `NOTIFICATION_DIGEST_TIME_LOCAL` trong ngày, enqueue 1 bản tin cho mỗi org chưa lưu trữ với `dedupe_key = "digest:<org_id>:<YYYY-MM-DD>"`.
  - Nếu `notifier` khởi động lại trong ngày, ràng buộc DB chặn gửi trùng. Nếu `notifier` tắt qua giờ cấu hình rồi bật lại trong cùng ngày, bản tin được gửi bù **1 lần** cho ngày đó và **không** gửi bù các ngày trước.
  - **Payload strict (cửa sổ 24h):** `{ org_slug, date, runs: { succeeded, failed, cancelled }, approvals: { uat, production, rejected }, hotfixes_opened, trains: { open, manifest_attached }, alerts_firing }` — chỉ số đếm và tên luật, không nội dung tự do.
- **Audit và cô lập lỗi:**
  - Mỗi lần enqueue thành công ghi `audit_events` với `action = 'notification.rule_enqueued'` (`event_kind`, `rule`/`digest`, `org_id`, **không** ghi địa chỉ email). Khi dedupe chặn, không ghi audit để tránh nhiễu.
  - Lỗi đánh giá ở một org được redact log và không làm dừng đánh giá các org khác.
