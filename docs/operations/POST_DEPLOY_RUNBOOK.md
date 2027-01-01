# Runbook sau deploy: health check, rollback, giữ bằng chứng và postmortem (P6-11)

> **Trạng thái:** `Đang áp dụng` · Tài liệu vận hành cho Owner và người vận hành trên VPS.
> Liên quan: `docs/operations/RELEASE_POLICY.md` (§6–§7, `v1.0.4`), `docs/operations/RELEASE_AUTOMATION.md` (§5–§6), `docs/operations/BACKUP_RESTORE.md`, `docs/operations/NOTIFICATIONS.md`.
> Quy tắc cứng (`CLAUDE.md` §2): agent không tự deploy production, không tự duyệt UAT/production, và **không bao giờ chạy `migrate down` trên production**.

---

## 1. Luồng bằng chứng và hậu kiểm tổng quát

1. **Tự động khi chạy `deploy/release.sh` (bỏ qua khi `--dry-run`):**
   - Mỗi lần chạy thật tạo `$DEPLOY_DIR/evidence/<UTC yyyymmddThhmmssZ>/` (quyền thư mục `700`, file `600`, chủ sở hữu `root`) gồm `summary.txt` (khi thành công), `steps.log` (đã lọc dòng `KEY=VALUE` chứa `PASSWORD|SECRET|TOKEN|KEY`), và `result.txt` (`result=OK|GATE_FAILED|BACKUP_FAILED|MIGRATE_FAILED|DEPLOY_FAILED|SMOKE_FAILED` + bước dừng, luôn ghi qua `trap EXIT`).
2. **Gom bằng chứng sự cố theo yêu cầu (`deploy/collect-evidence.sh`):**
   - Chạy `sudo /opt/aidevteam/collect-evidence.sh [--out <dir>]` **trước** khi khởi động lại hoặc rollback thủ công nếu có thể, để giữ snapshot log và trạng thái container tại thời điểm lỗi.
   - Chỉ đọc: lấy 200 dòng cuối `deploy.log`, `docker compose ps`, 200 dòng cuối log `api`/`web`/`notifier` (đã lọc `KEY=VALUE`), status code `curl` các `HEALTH_URLS` (không ghi body), và chỉ các dòng `IMAGE_*` của `release.env` / `release.prev.env`. Tuyệt đối không chạy `docker inspect`, `env`, hoặc đọc `app.env`/`.pgpass`.
3. **Soạn nháp postmortem (`pnpm release:postmortem`):**
   - Chạy trên máy điều phối sau khi chép thư mục bằng chứng (hoặc đọc bản sạch không chứa secret):
     ```bash
     pnpm release:postmortem \
       --evidence <dir> \
       --incident <INC-YYYYMMDD-NNN|none> \
       --version <x.y.z> \
       --out docs/incidents/<INC-YYYYMMDD-NNN>.md
     ```
   - Sinh bản nháp theo `docs/operations/POSTMORTEM_TEMPLATE.md` (không gọi mạng, không ghi đè file đã có). Đường dẫn dưới `docs/` dùng trực tiếp làm `incident_report_ref` khi đóng hotfix bước `INCIDENT_POSTMORTEM` (`P6-04`).

---

## 2. Bảng quyết định theo tình huống

| Tình huống | Điều kiện nhận biết | Lệnh thao tác | Bằng chứng cần giữ | Ai quyết định | Khi nào mở hotfix SEV1/SEV2 |
|---|---|---|---|---|---|
| **1. Health fail lúc deploy** *(đã tự rollback)* | `release.sh` dừng ở bước 6 (`result=DEPLOY_FAILED` trong `result.txt`); `deploy.sh` tự chạy `action=auto_rollback` | 1. `sudo /opt/aidevteam/collect-evidence.sh`<br>2. Kiểm tra `deploy.log` dòng `action=auto_rollback result=...`<br>3. Chạy lại `sudo /opt/aidevteam/smoke.sh --api-url ... --web-url ...` | - `$DEPLOY_DIR/evidence/<UTC>/` (`steps.log`, `result.txt`)<br>- Thư mục `collect-evidence.sh` (`deploy.log`, `compose-ps.txt`, `api.log`, `web.log`, `notifier.log`, `worker.log`, `health.txt`, `release.env`, `release.prev.env`) | - Rollback container: **tự động** bởi `deploy.sh`<br>- Hướng xử lý tiếp (giữ bản cũ hay hotfix): **Owner** (`residoken-wq`) | - Mở **SEV1** ngay nếu `auto_rollback` cũng `HEALTH_FAILED` hoặc dịch vụ ngừng hoạt động.<br>- Mở **SEV1/SEV2** nếu migration bước 5 làm bản cũ không tương thích schema. Nếu rollback tự động ổn định → sửa cho release train sau. |
| **2. Smoke fail** | `release.sh` dừng ở bước 7 (`result=SMOKE_FAILED`); **không** tự rollback | 1. `sudo /opt/aidevteam/collect-evidence.sh`<br>2. Kiểm tra mục `FAIL` trong `steps.log` (phân biệt lỗi thật ở `api-*`/`web-*` với lỗi hairpin NAT ở `public-*`)<br>3. Nếu Owner duyệt rollback container:<br>`sudo DEPLOY_DIR=/opt/aidevteam /opt/aidevteam/deploy.sh --rollback --health-url <HEALTH_URL>`<br>4. Chạy lại `smoke.sh` sau rollback | - `$DEPLOY_DIR/evidence/<UTC>/` (`steps.log`, `result.txt`)<br>- Snapshot `collect-evidence.sh` trước và sau rollback | - **Owner** (`residoken-wq`) quyết định rollback hay xác minh thêm (ví dụ `--skip-public-smoke` khi hairpin NAT); **không** tự rollback ở `release.sh` | - Mở **SEV1** nếu người dùng không truy cập được hoặc lỗi API/Web nghiêm trọng sau deploy.<br>- Mở **SEV2** nếu chức năng chính suy giảm và cần vá khẩn thay vì chờ train ngày hôm sau. |
| **3. UAT fail** | Health/smoke kỹ thuật pass, nhưng Owner kiểm thử trên production (`uat_signed_off`) từ chối | 1. `sudo /opt/aidevteam/collect-evidence.sh`<br>2. Rollback container theo manifest:<br>`sudo DEPLOY_DIR=/opt/aidevteam /opt/aidevteam/deploy.sh --rollback --health-url <HEALTH_URL>`<br>3. Chạy `smoke.sh` xác nhận bản cũ ổn định<br>4. Ghi nhận kết quả vào `POST_RELEASE_REPORT.md` và nháp postmortem | - Bằng chứng `release.sh` + `collect-evidence.sh`<br>- Ghi chú UAT fail của Owner trên PR manifest<br>- Log rollback trong `deploy.log` | - **Owner** (`residoken-wq`) — người ký UAT duy nhất (`alternate_approver: null`) | - Mở **SEV1/SEV2** nếu lỗi UAT phơi bày lỗ hổng bảo mật/dữ liệu hoặc không rollback sạch được.<br>- Nếu rollback về bản cũ an toàn và không ảnh hưởng khẩn cấp → dời item sang release train kế tiếp. |
| **4. Lỗi dữ liệu** *(restore vào DB rỗng, **không** `migrate down`)* | Sai lệch/hỏng dữ liệu sau migration hoặc deploy | 1. `sudo /opt/aidevteam/collect-evidence.sh`<br>2. Lấy tên file backup + `sha256` từ `summary.txt` hoặc `steps.log`<br>3. Tạo DB mới, **rỗng**, thuộc role của app:<br>`createdb -h <db-host> -U <admin-user> -O <app-role> aidevteam_restore_<ts>`<br>4. Restore bằng role của app, **không** dùng admin, nếu không app bị `permission denied` (**cấm** `migrate down`). Quay lui bản release: theo [ROLLBACK_WITH_DB_RESTORE.md](./ROLLBACK_WITH_DB_RESTORE.md):<br>`env PGHOST=<db-host> PGUSER=<app-role> /opt/aidevteam/restore.sh --file <BACKUP_DIR>/<BACKUP_FILE> --target-db aidevteam_restore_<ts> --yes`<br>5. Đối chiếu số dòng + `schema_migrations`, cập nhật `DATABASE_URL` trong `app.env` sang DB mới (khi Owner duyệt), rollback container và kiểm tra `/health/ready` | - `summary.txt` / `steps.log` có `backup_file` + `backup_sha256`<br>- Snapshot `collect-evidence.sh`<br>- Output `restore.sh` + số dòng kiểm chứng (không ghi dữ liệu khách hàng) | - **Owner** (`residoken-wq`) bắt buộc phê duyệt trước khi đổi `DATABASE_URL` production sang DB đã restore | - Luôn coi là **SEV1** nếu mất/sai dữ liệu production: mở hotfix `INC-YYYYMMDD-NNN` ngay và hoàn tất `INCIDENT_POSTMORTEM` sau khôi phục. |
| **5. `notifier` lỗi sau rollback** | `api` và `web` healthy sau rollback, nhưng `notifier` vòng lặp restart (do image cũ chưa có `dist/notifier-main.js` hoặc lỗi cấu hình SMTP fail-closed) | 1. `sudo /opt/aidevteam/collect-evidence.sh` (giữ `notifier.log` và `compose-ps.txt`)<br>2. Xem log chi tiết:<br>`sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=30 notifier`<br>3. Nếu cần dừng vòng restart:<br>`sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop notifier`<br>4. Không tắt fail-closed của `RELEASE_APPROVAL_VERIFY_ENABLED` hoặc duyệt qua chat | - `collect-evidence.sh` (`notifier.log`, `compose-ps.txt`, `release.env`, `release.prev.env`)<br>- Bản ghi `audit_events` (`notification.email_failed`) nếu truy vấn DB | - Người vận hành có thể `stop notifier` sau khi giữ bằng chứng để dừng restart loop<br>- **Owner** quyết định tạm dừng phát hành có `RELEASE_APPROVAL_VERIFY_ENABLED=true` hay triển khai bản sửa | - Mở **SEV2** nếu `notifier` lỗi làm tắc thông báo phê duyệt khẩn cấp (`O-08`) hoặc do cấu hình SMTP hỏng trên bản hiện tại.<br>- Nếu chỉ do rollback tạm về image trước OPS-06 trong khi `RELEASE_APPROVAL_VERIFY_ENABLED=false` → xử lý ở release train tiếp theo. |

---

## 3. Chi tiết xử lý sau sự cố và chuyển trạng thái Hotfix

> Sau **mọi** lần `deploy.sh --rollback` thủ công, chạy `release deployment withdraw <org> <project> rollback <github_user_id>` nếu project có bản ghi deploy (`RELEASE_AUTOMATION.md` §5.2). Không chạy thì hệ thống vẫn coi bản vừa bị rollback là bản đang chạy.

1. **Không sửa bằng tay dữ liệu bằng chứng gốc:** Thư mục trong `$DEPLOY_DIR/evidence/` giữ nguyên quyền `700`/`600` làm nguồn kiểm toán.
2. **Tạo bản nháp postmortem:**
   ```bash
   pnpm release:postmortem \
     --evidence /path/to/copied-evidence \
     --incident INC-20261206-001 \
     --version 0.2.1 \
     --out docs/incidents/INC-20261206-001.md
   ```
   - Mục **Nguyên nhân** luôn khởi tạo là `CHƯA XÁC ĐỊNH` để người phụ trách điền sau khi điều tra.
   - Script tính `sha256` từng file trong `--evidence` và không ghi đè file `--out` đã tồn tại.
3. **Đóng hotfix SEV1/SEV2 (nếu có):**
   - Theo `RELEASE_POLICY.md` §7 và `P6-04`, sau `HEALTHCHECK` chuyển sang `INCIDENT_POSTMORTEM` với `incident_report_ref` trỏ tới `docs/incidents/INC-YYYYMMDD-NNN.md` (hoặc URL GitHub của file sau khi PR merge).
   - Bảo đảm thực hiện đủ `regression_tests_and_followup_review`.

---

## 4. Ghi chú CI (chờ Owner xác nhận)

Task P6-11 không sửa `.github/**`. Nếu Owner đồng ý bổ sung test mới vào job CI `"Deploy script tests"` (`.github/workflows/ci.yml`), lệnh cần thêm là:

```bash
bash tests/deploy/test_collect_evidence.sh
```
