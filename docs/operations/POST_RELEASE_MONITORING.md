# Checklist Giám sát Sau Release (Post-Release Monitoring)

> **Người thực hiện:** **Người vận hành / Owner (`228839459`)** thao tác thủ công trên VPS hoặc máy ngoài VPS. **Claude và agent (`agy`) không đăng nhập, không chạy lệnh và không thao tác trên VPS/production** (`CLAUDE.md` §0, §2 quy tắc 1).
>
> **Nguyên tắc biên soạn:** Mọi lệnh trong tài liệu này được trích nguyên văn từ `CLAUDE.md` §11 hoặc các runbook đã merge trong repo. Không đặt lệnh/flag tự tạo; hạng mục nào chưa có công cụ tự động được ghi rõ **`CHƯA CÓ CÔNG CỤ`**. Không đọc/in `app.env`, `.pgpass`, `smtp-password`, `agent_runs.log`, `notification_outbox.payload`, hoặc chạy `docker inspect` / `env` (`docs/operations/OPS_RUNBOOK.md` §2.1, §2.4, §2.5; `docs/operations/POST_DEPLOY_RUNBOOK.md` §1).

---

## 1. T+0 — Ngay sau deploy (trước và ngay sau UAT)

- [ ] **Smoke check trên VPS** (bỏ `--public-url` nếu VPS gặp hairpin timeout tới NPM; kỳ vọng `api-live`, `api-ready`, `web-root` đạt `PASS`, exit `0`, `docs/operations/POST_DEPLOY_RUNBOOK.md` §2):
  ```bash
  sudo /opt/aidevteam/smoke.sh --api-url ... --web-url ...
  ```
  Cú pháp đầy đủ từ `CLAUDE.md` §11 (khi chạy từ máy có đường tới cả API/Web/NPM):
  ```bash
  bash deploy/smoke.sh --api-url http://127.0.0.1:3001 --web-url http://192.168.250.40:3301 [--public-url https://...]
  ```
- [ ] **Health probe nội bộ trên VPS** (kỳ vọng HTTP `200`; nếu `503` kiểm tra DB/migration, `docs/operations/CICD.md` §3.4, `release-run.sh` mục D2, `docs/operations/RELEASE_AUTOMATION.md` §5.0):
  ```bash
  curl -fsS http://127.0.0.1:3001/health/ready
  ```
- [ ] **Header bảo mật API (`FIX-03`)** (kỳ vọng `200` và đủ 5 header bảo mật, `release-run.sh` mục D2, `docs/operations/RELEASE_AUTOMATION.md` §5.0):
  ```bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  ```
- [ ] **Kiểm tra cờ tắt mặc định trên endpoint** (khi release cấu hình tắt Gateway, kỳ vọng `404`, `release-run.sh` mục D3):
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/support/embed/frame-policy
  ```
- [ ] **Kiểm tra domain công khai & header từ máy ngoài VPS** (kỳ vọng `200` hoặc redirect `/login` cùng domain, đủ HSTS, `X-Content-Type-Options`, CSP, `RELEASE_AUTOMATION.md` §5.0, sau bước 3):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
- [ ] **Kiểm tra trạng thái container `api`, `web`, `notifier` và log policy / notifier** (kỳ vọng các service `running`/`Up`, `policy_loaded version=1.0.4`, `notifier` nghỉ hoặc active đúng cấu hình, `release-run.sh` mục D1):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api 2>&1 | grep -E 'policy_' | tail -3
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=20 notifier 2>&1 | grep -E 'notifier' | tail -3
  ```
- [ ] **Gom bằng chứng ngay nếu phát hiện bất thường trước khi khởi động lại/rollback** (`docs/operations/OPS_RUNBOOK.md` §2.1, `CLAUDE.md` §11):
  ```bash
  sudo /opt/aidevteam/collect-evidence.sh [--out <dir>] [--health-url <url>]
  ```
- [ ] **UAT sau deploy trên production & ký `/approve-uat <digest>`**: thực hiện theo `UAT_CHECKLIST.md` của release tương ứng (`docs/operations/RELEASE_AUTOMATION.md` §5.0, sau bước 3); Owner (`228839459`) comment `/approve-uat <digest>` trên PR manifest nếu đạt (`docs/operations/RELEASE_POLICY.md` §2, §4).
- [ ] **Thu thập metrics realtime / cảnh báo T+0 đẩy tự động ra ngoài VPS**: **`CHƯA CÓ CÔNG CỤ`** (repo chưa có Prometheus/Grafana hoặc probe giám sát ngoài tự động; kiểm tra thủ công bằng các lệnh trên).

---

## 2. T+1h — Sau deploy 1 giờ (ổn định ngắn hạn)

- [ ] **Kiểm tra nhanh `/health/ready` nội bộ** (kỳ vọng mã HTTP `200`, `docs/operations/OPS_RUNBOOK.md` §2.2):
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/health/ready
  ```
- [ ] **Kiểm tra domain công khai từ máy ngoài VPS** (không lỗi `502`/`504` qua NPM, giữ nguyên header bảo mật, `RELEASE_AUTOMATION.md` §5.0, sau bước 3):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
- [ ] **Kiểm tra trạng thái container và 50 dòng log gần nhất** (không có restart loop hay lỗi kết nối DB/5xx liên tiếp, `docs/operations/OPS_RUNBOOK.md` §2.1, §2.5):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 api web
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 notifier
  ```
- [ ] **Kiểm tra schema migration (chỉ đọc)** (khớp tổng số migration dự kiến của release, `docs/operations/OPS_RUNBOOK.md` §2.2):
  ```bash
  psql -w -X -c "SELECT max(version) AS max_version, count(*) AS total_migrations FROM schema_migrations;"
  ```
- [ ] **Kiểm tra hàng đợi run, worker và outbox email** (trên UI đã đăng nhập: mở `/agents/monitor` và `/metrics` tương ứng `GET /agents/monitor` và `GET /metrics/runs?window=24h`, `docs/operations/RUN_METRICS.md` §1; kiểm tra DB chỉ đọc, tuyệt đối không đọc `log`/`payload`, `docs/operations/OPS_RUNBOOK.md` §2.4–§2.5):
  ```bash
  psql -w -X -c "SELECT id, status, attempt, queued_at, started_at, lease_expires_at FROM agent_runs WHERE status IN ('QUEUED', 'RUNNING') ORDER BY queued_at ASC LIMIT 50;"
  psql -w -X -c "SELECT id, channel, event_kind, state, attempts, next_attempt_at, lease_until, last_error_code, created_at, sent_at FROM notification_outbox WHERE state IN ('pending', 'sending', 'failed') ORDER BY created_at DESC LIMIT 50;"
  psql -w -X -c "SELECT id, action, target_id, occurred_at, metadata->>'event_kind' AS event_kind, metadata->>'attempts' AS attempts, metadata->>'error_code' AS error_code FROM audit_events WHERE action IN ('notification.email_sent', 'notification.email_failed') ORDER BY occurred_at DESC LIMIT 30;"
  ```
- [ ] **Lập bản nháp báo cáo sau release & approval record** (chạy trên máy điều phối sau khi nhận log sạch, chỉ GET GitHub API, `CLAUDE.md` §11, `docs/operations/RELEASE_AUTOMATION.md` §3 — lưu ý hạn chế digest JSON ghi tại `docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 3):
  ```bash
  pnpm release:report --repo residoken-wq/aidevteam --manifest-pr <N> --manifest <path> --deploy-log <file> --smoke-log <file> --approver-ids <ids> --out <dir> [--audit-anchor <file>] [--json]
  ```
- [ ] **Theo dõi APM / độ trễ từng endpoint HTTP tự động**: **`CHƯA CÓ CÔNG CỤ`** (ngoài số liệu run tại `GET /metrics/runs?window=24h` và log container thủ công).

---

## 3. T+24h — Sau deploy 24 giờ (chu kỳ ngày, backup, cron)

- [ ] **Kiểm tra smoke trên VPS và domain công khai từ máy ngoài VPS** (`docs/operations/POST_DEPLOY_RUNBOOK.md` §2, `RELEASE_AUTOMATION.md` §5.0, sau bước 3):
  ```bash
  sudo /opt/aidevteam/smoke.sh --api-url ... --web-url ...
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
- [ ] **Kiểm tra uptime / trạng thái container sau 24h** (`docs/operations/OPS_RUNBOOK.md` §2.1):
  ```bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  ```
- [ ] **Kiểm tra cron backup DB hằng ngày trên VPS (RPO 24 giờ, `D-2026-12-21-07`)** (kỳ vọng có file `.dump` + `.sha256` mới nhất trong 24h và dòng `backup ok`, `docs/operations/BACKUP_RESTORE.md` §3, `docs/operations/OPS_RUNBOOK.md` §2.2, `docs/operations/BACKUP_OFFSITE.md` §3):
  ```bash
  ls -lh /var/backups/aidevteam/
  tail -5 /var/log/aidevteam-backup.log
  ```
- [ ] **Kiểm tra kéo backup mã hoá ngoài VPS trên Máy 1** (nếu Owner đã cài đặt `docs/operations/BACKUP_OFFSITE.md` §B1–B7; kỳ vọng có dòng `copied file=…`, `docs/operations/BACKUP_OFFSITE.md` §3):
  ```powershell
  Get-Content $env:USERPROFILE\aidevteam-offsite.log -Tail 3
  ```
  Nếu Owner chưa hoàn tất cài đặt offsite backup thì phần kiểm tra tự động ngoài VPS vẫn ở trạng thái **`CHƯA CÓ CÔNG CỤ`** hoạt động trên production (`docs/reports/DR_DRILL_REPORT.md` §4).
- [ ] **Kiểm tra số liệu run cửa sổ 24h & cảnh báo**: mở `/metrics` (`GET /metrics/runs?window=24h`) và `/agents/monitor` (`GET /agents/monitor`) để rà `failure_rate`, `backlog.due`, `stuck.running_unconfirmed`, `stuck.queued_over_threshold` và `alerts` (`failure_rate_above` = `0.2`, `queued_max_age_ms` = `1800000` sau khi cấu hình trên VPS theo `D-2026-12-21-12`; `docs/operations/RUN_METRICS.md` §1, §3, `docs/operations/OPS_RUNBOOK.md` §2.4).
- [ ] **Kiểm tra danh sách release train & hotfix trong 24h (chỉ đọc)** (`docs/operations/OPS_RUNBOOK.md` §2.8):
  ```bash
  node packages/db/dist/admin-cli.js release train list <org_slug> <project_slug>
  node packages/db/dist/admin-cli.js release hotfix list <org_slug> <project_slug>
  ```
- [ ] **Rà soát nhật ký `audit_events` gần nhất (chỉ đọc)** (`docs/operations/OPS_RUNBOOK.md` §2.7):
  ```bash
  psql -w -X -c "SELECT id, org_id, actor_github_user_id, action, target_type, target_id, occurred_at FROM audit_events ORDER BY occurred_at DESC LIMIT 100;"
  ```
- [ ] **Cảnh báo tự động tài nguyên VPS (CPU/RAM/đĩa) & thu log proxy NPM**: **`CHƯA CÓ CÔNG CỤ`** trong repo.

---

## 4. T+7 ngày — Hậu kiểm 7 ngày (xu hướng, diễn tập khôi phục, tuân thủ)

- [ ] **Đánh giá xu hướng run 7 ngày**: mở `/metrics` (`GET /metrics/runs?window=7d`) để rà `failure_rate`, `queue_wait_ms` (`p50`, `p95`, `max`), `run_duration_ms`, `top_error_codes` (`docs/operations/RUN_METRICS.md` §1).
- [ ] **Kiểm tra chuỗi backup 7 ngày và retention (`BACKUP_KEEP=14`)** (`docs/operations/OPS_RUNBOOK.md` §2.2, `docs/operations/BACKUP_OFFSITE.md` §3):
  ```bash
  ls -lh /var/backups/aidevteam/
  tail -5 /var/log/aidevteam-backup.log
  ```
- [ ] **Diễn tập restore định kỳ vào DB thử rỗng (RTO 4 giờ, `D-2026-12-21-07`)** (tạo DB rỗng, không đụng DB production, xong thì xoá DB thử; nếu thời gian khôi phục vượt **4 giờ** thì coi là vi phạm RTO và cần ghi postmortem, `docs/operations/BACKUP_RESTORE.md` §4, `docs/operations/OPS_RUNBOOK.md` §2.2):
  ```bash
  createdb -h <db-host> -U <admin-user> aidevteam_restore
  env PGHOST=<db-host> PGUSER=<admin-user> /opt/aidevteam/restore.sh --file /var/backups/aidevteam/aidevteam-<UTC>.dump --target-db aidevteam_restore --yes
  ```
  Nếu đã bật backup offsite, thực hiện thêm bước giải mã `.dump.age` từ Drive theo `docs/operations/BACKUP_OFFSITE.md` §B7 (hiện `UNVERIFIED` theo `docs/reports/DR_DRILL_REPORT.md` §4).
- [ ] **Kiểm tra ruleset/branch protection, SCA & quét secret (trên máy điều phối, chỉ đọc)** (`CLAUDE.md` §11):
  ```bash
  pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main [--json]
  pnpm audit --audit-level high
  gitleaks git --no-banner --redact --log-opts="HEAD" .
  ```
- [ ] **Rà soát hạn dùng classic PAT `read:packages`**: kiểm tra thủ công theo lịch cá nhân của Owner (`docs/releases/0.1/POST_RELEASE_REPORT.md` §7 mục 3; `docs/operations/CICD.md` §3.2) — **`CHƯA CÓ CÔNG CỤ`** kiểm tra hạn PAT tự động trong repo.
- [ ] **Báo cáo tổng hợp SLA / xu hướng sự cố tuần tự động**: **`CHƯA CÓ CÔNG CỤ`** (có thể xuất biên nhận approval JSON/CSV tại `/audit` theo `docs/governance/DECISION_LOG.md` D-2026-12-07-02).

---

## 5. Tiêu chí kích hoạt hotfix SEV1 / SEV2 & xử lý sự cố (tham chiếu)

> Tài liệu này **không chép lại nội dung policy**; người vận hành đối chiếu trực tiếp các mục quy định hiện hành dưới đây:

- **Quy trình và thẩm quyền hotfix `SEV1` / `SEV2`:** xem `docs/operations/RELEASE_POLICY.md` §1 (mục 2), §3 (Ma trận release & High-risk triggers), §7 (Workflow `INCIDENT_CONFIRMED → HOTFIX_BRANCH → TARGETED_TESTS → SECURITY/QA_REVIEW → AWAITING_SEPARATE_OWNER_APPROVAL → PRODUCTION_DEPLOY → HEALTHCHECK → INCIDENT_POSTMORTEM`), và §8 (Kiểm soát & audit).
- **Bảng thang báo động và quy trình xử lý theo từng tình huống sự cố** (API/Web không lên, DB hỏng/mất dữ liệu, mất VPS, run kẹt/mất heartbeat, `notifier` không gửi email, release lỗi sau deploy, nghi lộ secret, Owner vắng): xem `docs/operations/OPS_RUNBOOK.md` §1 và §2.1–§2.8.
- **Bảng quyết định sau deploy** (health fail, smoke fail, UAT fail, lỗi dữ liệu, `notifier` restart loop sau rollback): xem `docs/operations/POST_DEPLOY_RUNBOOK.md` §2.
  - Lệnh rollback thủ công khi được Owner quyết định (`docs/operations/POST_DEPLOY_RUNBOOK.md` §2):
    ```bash
    sudo DEPLOY_DIR=/opt/aidevteam /opt/aidevteam/deploy.sh --rollback --health-url <HEALTH_URL>
    ```
  - Tuyệt đối không chạy `migrate down` trên production; lỗi dữ liệu phải restore vào DB rỗng (`docs/operations/OPS_RUNBOOK.md` §2.2, `docs/operations/POST_DEPLOY_RUNBOOK.md` §2).
- **Gợi ý mức SEV cho Support Ticket** (chỉ gợi ý, bắt buộc con người xác nhận trước khi trình mở hotfix): xem `docs/operations/SUPPORT_SEVERITY.md` §1–§4.
- **Thu thập bằng chứng và lập nháp postmortem bắt buộc cho sự cố** (`CLAUDE.md` §11, `docs/operations/POSTMORTEM_TEMPLATE.md`):
  ```bash
  sudo /opt/aidevteam/collect-evidence.sh [--out <dir>] [--health-url <url>]
  pnpm release:postmortem --evidence <dir> --incident <INC-YYYYMMDD-NNN|none> --version <x.y.z> --out docs/incidents/<INC-YYYYMMDD-NNN>.md
  ```

---

## Owner cần kiểm tra

- [ ] Xác nhận lịch kiểm tra `T+0`, `T+1h`, `T+24h`, `T+7 ngày` phù hợp với nhịp vận hành thực tế của production.
- [x] Phê duyệt giá trị chính thức cho `RPO` / `RTO` (`RPO 24 giờ / RTO 4 giờ`, `D-2026-12-21-07`) và 2 ngưỡng cảnh báo run (`RUN_ALERT_FAILURE_RATE=0.2`, `RUN_ALERT_QUEUED_MAX_AGE_MS=1800000`, `D-2026-12-21-12`, PR #323 chờ merge).
- [ ] Cấu hình 2 ngưỡng `RUN_ALERT_*` đã duyệt vào `/etc/aidevteam/app.env` trên VPS (`docs/operations/RUN_METRICS.md` §3) và phê duyệt khi sẵn sàng cho 2 ngưỡng còn `CHƯA CẤU HÌNH` (`RUN_ALERT_QUEUE_WAIT_P95_MS`, `RUN_ALERT_RUNNING_UNCONFIRMED`).
- [ ] Hoàn tất cài đặt và diễn tập giải mã backup ngoài VPS (`docs/operations/BACKUP_OFFSITE.md` §B1–B7) để checklist `T+24h` và `T+7 ngày` có thể kiểm chứng khôi phục thực tế.
- [ ] Quyết định có cần mở task bổ sung công cụ giám sát/cảnh báo tự động cho các hạng mục đang ghi `CHƯA CÓ CÔNG CỤ` (uptime/proxy alert, theo dõi hạn PAT, báo cáo tuần).
