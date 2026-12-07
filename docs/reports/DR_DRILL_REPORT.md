# Báo cáo diễn tập DR / Restore & Kiểm thử chuỗi báo động (P7-07)

> **Cảnh báo:** Diễn tập chỉ chạy cục bộ trên PostgreSQL test (`127.0.0.1:55432`, DB kết thúc bằng `_test`), **không** chạy trên VPS hay production.
> **RPO / RTO:** Vẫn ở trạng thái **`CHƯA CẤU HÌNH`** cho tới khi Owner (`residoken-wq`) phê duyệt; các số đo dưới đây chỉ phản ánh thời gian đo được trong môi trường thử nghiệm.
> **Trạng thái (cập nhật 07/12/2026, Claude QA):** chuỗi báo động (`escalation-drill.test.ts`) **PASS**. `test_dr_drill.sh` **PASS 18/18** và `test_backup_restore.sh` **PASS 19/19** khi chạy bằng client PostgreSQL 16.16 trong container (mục 2.3). Trên host Windows (client 18.6), backup bị chặn đúng thiết kế, như ghi ở mục 2.1. Mọi bước trên VPS vẫn `UNVERIFIED`.

---

## 1. Môi trường thực tế

- **Hệ điều hành:** Windows (`win32`) + Git Bash (`/usr/bin/bash`)
- **Node.js / pnpm:** `v24.22.3` / `10.34.9`
- **PostgreSQL server (`127.0.0.1:55432`):** `PostgreSQL 16.16 (Debian 16.16-1.pgdg12+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14+deb12u1) 12.2.0, 64-bit`
- **PostgreSQL client trên Windows host (`C:\Program Files\PostgreSQL\18\bin`):** `pg_dump (PostgreSQL) 18.6` / `pg_restore` `18.6` / `psql` `18.6` (lệch major so với server `16.16`; không có client PostgreSQL 16 trên host Windows)

---

## 2. Kết quả diễn tập DR (`tests/dr/test_dr_drill.sh` và `tests/backup/test_backup_restore.sh`)

### 2.1. Lần chạy thật trên host Windows (lệch client 18.6 vs server 16.16)

Lệnh đã chạy qua Git Bash:
```bash
PATH=/c/Progra~1/PostgreSQL/18/bin:$PATH PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres bash tests/dr/test_dr_drill.sh
```

Kết quả thật (`exit_code = 1`, `passed=2 failed=16`):
- **Bước 1 (Migrate & seed `dr_src_test`):** **PASS** — áp dụng 36 migration (`0001`..`0036`), seed đủ 16 bảng với dữ liệu giả (`orgs=2 users=3 user_allowlist=3 roles=2 role_bindings=2 projects=1 workers=1 tasks=1 agent_runs=1 release_manifests=1 release_approvals=1 hotfixes=1 hotfix_events=1 notification_outbox=1 audit_events=6 schema_migrations=36`).
- **Bước 2 (`deploy/backup.sh`):** **FAIL (chốt phiên bản chặn đúng thiết kế)** — `ERROR: pg_dump major version 18 != server major 16; use the matching client (e.g. /usr/lib/postgresql/16/bin)`.
- **Bước 3 (Giả lập thảm hoạ `DROP DATABASE dr_src_test`):** **PASS** — đã xoá `dr_src_test`.
- **Bước 4–5 (Restore & kiểm tra sau khôi phục):** **FAIL** do không có file `.dump` từ bước 2 (`missing backup archive from step 2`, `relation ... does not exist` cho các bảng nghiệp vụ và kiểm tra trigger bất biến).

Thời gian đo được (trong lần chạy lỗi ở bước 2, không đại diện cho RTO restore thật):
- `step_1_migrate_seed=32.342s`
- `step_2_backup=1.577s`
- `step_3_disaster_drop=17.987s`
- `step_4_restore=0.298s` *(bỏ qua restore thực tế do thiếu archive từ bước 2)*
- `step_5_verify=11.435s`
- `total=66.130s`

Kiểm tra `tests/backup/test_backup_restore.sh` trên cùng môi trường:
```bash
PATH=/c/Progra~1/PostgreSQL/18/bin:$PATH PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres bash tests/backup/test_backup_restore.sh
```
- Kết quả thật: `passed=8 failed=11` (`exit_code = 1`), cùng nguyên nhân `ERROR: pg_dump major version 18 != server major 16`.

### 2.2. Cách chạy hoàn chỉnh khi có `pg_dump`/`pg_restore` 16 hoặc container PostgreSQL 16

- **Trên Linux / CI (`ubuntu-latest` có `postgresql-client-16`):**
  ```bash
  pnpm build:packages
  PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres bash tests/dr/test_dr_drill.sh
  PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres bash tests/backup/test_backup_restore.sh
  ```
- **Trên Windows khi thiếu `pg_dump`/`pg_restore` 16 trên host:** chạy từ container PostgreSQL 16 sẵn có (có sẵn `pg_dump`/`pg_restore` 16 khớp server) hoặc cài client PostgreSQL 16 trên runner rồi trỏ `PATH` tới thư mục `bin` của bản 16 trước khi gọi hai script trên qua Git Bash. *(Lưu ý: agent chạy headless bị cấm dùng `docker`/`WSL` theo `.agent/AGENT_PROTOCOL.md` §1 nên bước chạy qua container phải do QA / CI thực hiện.)*

---

### 2.3. Lần chạy thật bằng client PostgreSQL 16 (Claude QA, 07/12/2026)

**Môi trường:**
- container tạm `postgres:16-bookworm` (`pg_dump`/`pg_restore` **16.16**, Debian 16.16-1.pgdg12+1);
- `--network host` tới server test PostgreSQL **16.16** tại `127.0.0.1:55432`;
- Node **v24.22.3** linux-x64, tải từ nodejs.org và đã kiểm `SHASUMS256`;
- pnpm 10.34.9, chạy `pnpm install --frozen-lockfile` + `pnpm build:packages` trong container;
- mã nguồn chép từ worktree branch `ai/P7-07-ops-runbook-dr` (đã merge `origin/main`), bỏ qua `node_modules`.

**Lệnh:** `PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres TMPDIR=/tmp bash tests/dr/test_dr_drill.sh`

**Kết quả:** `passed=18 failed=0`, exit 0.
- Seed đủ 16 bảng.
- `backup.sh` tạo archive và `.sha256`.
- `DROP DATABASE dr_src_test`, rồi `restore.sh` restore vào `dr_restore_test` rỗng.
- (a) 0 migration chờ.
- (b) số dòng khớp ở mọi bảng đã seed.
- (c) trigger chặn `UPDATE`/`DELETE` trên `audit_events`, `release_manifests`, `release_approvals`, `hotfix_events`, `notification_outbox`.
- (d) checksum hỏng bị từ chối, target không bị đụng.
- (e) restore vào DB không rỗng bị từ chối.

**Thời gian đo** (chỉ cho máy test cục bộ với dữ liệu giả rất nhỏ; **không** dùng làm RPO/RTO):

| Bước | Giây |
|---|---|
| 1. migrate + seed | 8.353 |
| 2. backup | 1.120 |
| 3. xoá DB nguồn | 0.598 |
| 4. restore | 3.169 |
| 5. kiểm tra | 2.527 |
| **Tổng** | **16.073** |

**`tests/backup/test_backup_restore.sh`** cùng môi trường: `passed=19 failed=0`, exit 0.

**Kiểm tra ngược (AC-4), chạy trên bản sao script:**
- **M1:** ghi thêm 1 dòng `audit_events` vào DB nguồn **sau** khi backup, rồi chụp lại số dòng (giả lập dữ liệu chưa kịp backup) → `FAIL (b) row counts match…`, `passed=17 failed=1`, exit 1.
- **M2:** xoá mọi trigger không nội bộ trên `audit_events` của DB đã restore → `FAIL (c) trigger blocks UPDATE on audit_events`, `FAIL (c) trigger blocks DELETE on audit_events`, `passed=16 failed=2`, exit 1.

**Đề xuất cho Owner:** CI hiện chỉ chạy `tests/backup/test_backup_restore.sh` (job có client 16). Có thể thêm `bash tests/dr/test_dr_drill.sh` vào cùng job. Việc này cần sửa `.github/workflows/ci.yml`, nên phải là PR riêng do Owner duyệt.

## 3. Kết quả test chuỗi báo động (`apps/api/test/integration/escalation-drill.test.ts`)

Lệnh đã chạy:
```bash
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm --filter @aidevteam/api exec vitest run test/integration/escalation-drill.test.ts
```

Kết quả thật: **PASS** (`Test Files 1 passed (1)`, `Tests 2 passed (2)`, `Duration 58.20s`):
1. **Kịch bản gửi thành công (`openHotfix` SEV1 + `NotificationOutboxLoop.runTick()`):**
   - `openHotfix` tạo đúng 1 dòng `notification_outbox` (`hotfix_opened`, `state='pending'`), `payload` không chứa email hay `severity_justification`.
   - Transport giả thành công → `state='sent'`, `sent_at` khác `null`, audit `notification.email_sent` không chứa địa chỉ email.
   - Email văn bản thuần có `NOTICE_NO_REPLY_APPROVAL` và `NOTICE_OWNER_ABSENT_PAUSE`, không chứa URL hay lệnh `/approve-*`.
2. **Kịch bản lỗi SMTP liên tiếp (5 lần qua `next_attempt_at`, không `sleep` thật):**
   - Lần 1..4: `attempts` tăng `1..4`, `state='pending'`, `next_attempt_at > now()`, `last_error_code='ECONNREFUSED'` (độ dài ≤ 64, không chứa email hay token giả dựng lúc chạy).
   - Lần 5: `attempts=5`, `state='failed'`, audit `notification.email_failed` không chứa email hay token giả.
3. **Bất biến approval & hotfix:** Trong cả hai kịch bản (thành công và lỗi), số dòng `release_approvals` (`0`) và `hotfixes.state` (`INCIDENT_CONFIRMED`) không thay đổi.
4. **Kiểm tra ngược (mutation AC-4):** Sửa kỳ vọng test từ `state: "failed"` sang `state: "sent"` khi transport luôn lỗi → chạy lại test bị **FAIL** như kỳ vọng (`AssertionError: expected { state: 'failed', attempts: 5, ... } to deeply equal { state: 'sent', attempts: 5, ... }`, `exit_code = 1`). Đã khôi phục lại test xanh.

---

## 4. Hạng mục chưa kiểm chứng (`UNVERIFIED`)

- ~~Kết quả chạy xanh đầy đủ của bash drill và 2 kiểm tra ngược~~: **đã chạy** ở mục 2.3 (07/12/2026, container `postgres:16-bookworm`, client 16.16). Chỉ áp dụng cho DB test cục bộ, **không** phải VPS.
- Diễn tập trên VPS production (`192.168.250.40`), dựng VPS mới từ đầu, và giải mã `.dump.age` từ Google Drive bằng private key `age` offline (`docs/operations/BACKUP_OFFSITE.md` B7): **`UNVERIFIED`**.
- Thiết lập giá trị **RPO / RTO** chính thức: **`CHƯA CẤU HÌNH`** (chờ Owner quyết định).

---

## 5. Tài liệu liên quan

- Runbook vận hành sự cố & khôi phục: [OPS_RUNBOOK.md](../operations/OPS_RUNBOOK.md)
- Backup & restore runbook: [BACKUP_RESTORE.md](../operations/BACKUP_RESTORE.md)
- Backup ngoài VPS (`age` + Google Drive): [BACKUP_OFFSITE.md](../operations/BACKUP_OFFSITE.md)
