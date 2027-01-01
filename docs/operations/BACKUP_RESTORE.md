# Backup & restore — runbook (P1-11)

> Trạng thái: `IMPLEMENTATION_PENDING` — script có test tự động (CI + cục bộ, PostgreSQL 16.15); **chưa chạy trên staging/production**.
> Repo này **không** tự lên lịch backup trên server thật. Người vận hành tự đặt lịch thủ công (cron/systemd timer) trên VPS theo RPO/RTO đã được Owner duyệt (`D-2026-12-21-07`, PR #323 chờ merge).

## 1. Thông số

| Hạng mục | Giá trị |
|---|---|
| Công cụ | `deploy/backup.sh`, `deploy/restore.sh` (pg_dump/pg_restore, định dạng custom `-Fc`) |
| Phiên bản client | `pg_dump`/`pg_restore` **cùng major** với server (script chặn nếu khác). Lý do: CI 26/11 — `pg_dump` mới hơn ghi `SET transaction_timeout` mà PostgreSQL 16 không nhận → restore thất bại. Server production: `UNVERIFIED` |
| Nơi lưu mặc định | `BACKUP_DIR=/var/backups/aidevteam` (thư mục 700, file 600) |
| Số bản giữ lại | `BACKUP_KEEP=14` (mặc định) |
| Tần suất | Hằng đêm lúc `02:00` (`Asia/Ho_Chi_Minh`, người vận hành tự đặt lịch trên VPS — `D-2026-12-21-07`) |
| RPO / RTO | **RPO 24 giờ / RTO 4 giờ** (Owner duyệt, `D-2026-12-21-07`; PR #323 chờ merge) |
| Bản sao ngoài máy (off-site) | `CHƯA CẤU HÌNH` — bắt buộc trước production (mất VPS = mất backup) |
| Mã hóa backup khi chuyển off-site | `CHƯA CẤU HÌNH` |
| Quan hệ với backup DB "đã có" (D-OWN-13) | `UNVERIFIED` — script này bổ sung, không thay thế, cho tới khi Owner xác nhận |

## 2. Thông tin đăng nhập DB
- Dùng biến libpq: `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`.
- Mật khẩu **chỉ** qua file `~/.pgpass` hoặc `PGPASSFILE` (quyền 600). Script **từ chối** `PGPASSWORD` và không bao giờ đặt mật khẩu trên dòng lệnh.
- Dùng tài khoản DB **chỉ đọc** cho backup nếu có thể (`CHƯA CẤU HÌNH`).

## 3. Backup (người vận hành)

```bash
sudo -u aidevteam-backup env PGHOST=<db-host> PGPORT=5432 PGUSER=<backup-user> PGDATABASE=aidevteam /opt/aidevteam/backup.sh
```

Kết quả: `aidevteam-<UTC>.dump` + `.sha256`. Script kiểm tra archive đọc được (`pg_restore --list`) trước khi công bố, rồi xóa bản cũ quá `BACKUP_KEEP` (chỉ xóa file đúng mẫu tên).

Khi có lô niêm phong audit, script ghi thêm `aidevteam-<UTC>.anchor.jsonl` + `.sha256` (P1-08F). Không lấy được neo thì chỉ có dòng `WARNING: no audit anchor…`, backup vẫn thành công. Xem [AUDIT_SEAL.md](./AUDIT_SEAL.md) §3.

### Lịch backup hằng đêm (operator làm tay)

> **Lưu ý:** Repo này **không** tự cài đặt cron hay systemd timer trên server thật. Người vận hành tự cấu hình lịch chạy hằng đêm trên VPS để đáp ứng **RPO 24 giờ** (`D-2026-12-21-07`).

**Ví dụ cron** (`/etc/cron.d/aidevteam-backup`, chạy lúc `02:00 Asia/Ho_Chi_Minh` — nếu cron hệ thống dùng UTC thì tương đương `0 19 * * *` hoặc đặt `CRON_TZ=Asia/Ho_Chi_Minh`; mật khẩu chỉ đọc từ `.pgpass` / `PGPASSFILE` quyền `600`, không ghi giá trị mật khẩu vào crontab):

```cron
CRON_TZ=Asia/Ho_Chi_Minh
0 2 * * * aidevteam-backup PGHOST=<db-host> PGPORT=5432 PGUSER=<backup-user> PGDATABASE=aidevteam BACKUP_DIR=/var/backups/aidevteam /opt/aidevteam/backup.sh >> /var/log/aidevteam-backup.log 2>&1
```

**Ví dụ thay thế bằng systemd timer** (`/etc/systemd/system/aidevteam-backup.service` + `aidevteam-backup.timer`, gọi script `/opt/aidevteam/backup.sh` đã chép từ `deploy/backup.sh`):

```ini
# /etc/systemd/system/aidevteam-backup.service
[Unit]
Description=AI Dev Team logical DB backup

[Service]
Type=oneshot
User=aidevteam-backup
Environment=PGHOST=<db-host>
Environment=PGPORT=5432
Environment=PGUSER=<backup-user>
Environment=PGDATABASE=aidevteam
Environment=BACKUP_DIR=/var/backups/aidevteam
ExecStart=/opt/aidevteam/backup.sh
```

```ini
# /etc/systemd/system/aidevteam-backup.timer
[Unit]
Description=Run AI Dev Team DB backup nightly at 02:00 Asia/Ho_Chi_Minh

[Timer]
OnCalendar=*-*-* 02:00:00 Asia/Ho_Chi_Minh
Persistent=true

[Install]
WantedBy=timers.target
```

*(Kích hoạt timer: `sudo systemctl daemon-reload && sudo systemctl enable --now aidevteam-backup.timer`. Mật khẩu DB vẫn đọc từ `~/.pgpass` của user `aidevteam-backup` hoặc `PGPASSFILE`, mode `600`.)*

**Cách kiểm tra bản backup mới nhất `< 24 giờ`:**

```bash
find /var/backups/aidevteam -maxdepth 1 -name 'aidevteam-*.dump' -mtime -1 -ls
ls -lh /var/backups/aidevteam/ | tail -5
tail -5 /var/log/aidevteam-backup.log
```

## 4. Restore

Luôn restore vào **database mới, rỗng** rồi kiểm tra, không restore đè.

DB mới phải thuộc role của app (`<app-role>`, trên production là `aidevteam`), và `restore.sh` phải chạy bằng đúng role đó. `restore.sh` không giữ chủ sở hữu: chạy bằng tài khoản admin thì admin sở hữu mọi bảng và app bị `permission denied`.

```bash
createdb -h <db-host> -U <admin-user> -O <app-role> aidevteam_restore
```

```bash
env PGHOST=<db-host> PGUSER=<app-role> /opt/aidevteam/restore.sh --file /var/backups/aidevteam/aidevteam-<UTC>.dump --target-db aidevteam_restore --yes
```

`restore.sh` từ chối khi: checksum không khớp, target không rỗng, thiếu `--yes`, tên target không hợp lệ. Restore chạy trong một transaction, lỗi giữa chừng thì target vẫn rỗng.

Quay lui một bản release bằng backup trước migrate: làm theo [ROLLBACK_WITH_DB_RESTORE.md](./ROLLBACK_WITH_DB_RESTORE.md).

**Đối chiếu neo audit** trước khi bật lại worker, nếu đã có lô niêm phong: [AUDIT_SEAL.md](./AUDIT_SEAL.md) §3.4.

**Chuyển ứng dụng sang DB đã restore** (khi DB chính hỏng): đổi `DATABASE_URL` trong `/etc/aidevteam/app.env` sang `aidevteam_restore`, khởi động lại stack, kiểm tra `/health/ready` = 200. Đây là thao tác production → cần Owner duyệt theo policy.

## 5. Diễn tập (đề xuất trước UAT 03/12)
1. Backup DB staging → restore vào `aidevteam_restore_drill` → so số dòng các bảng chính và `schema_migrations`.
2. Ghi thời gian thực hiện làm số đo RTO ban đầu.
3. Xóa DB diễn tập.

## 6. Bằng chứng test & tài liệu liên quan
`tests/backup/test_backup_restore.sh` (31 kiểm tra, chạy trong CI): seed dữ liệu giả → backup → restore vào DB rỗng → số dòng 11 bảng khớp, phiên bản schema khớp, trigger append-only của audit vẫn hoạt động sau restore; từ chối target không rỗng / archive bị sửa / thiếu `--yes` / tên target có ký tự lạ / `PGPASSWORD`; retention đúng.

- Runbook vận hành sự cố & khôi phục tổng hợp: [OPS_RUNBOOK.md](./OPS_RUNBOOK.md)
- Diễn tập DR tự động: `tests/dr/test_dr_drill.sh` · Báo cáo kết quả diễn tập: [DR_DRILL_REPORT.md](../reports/DR_DRILL_REPORT.md)

## Owner cần kiểm tra
- [x] Đặt RPO/RTO và tần suất backup: **RPO 24 giờ / RTO 4 giờ**, backup hằng đêm (`D-2026-12-21-07`, PR #323).
- [ ] Đặt nơi lưu off-site và mã hóa (xem thêm [BACKUP_OFFSITE.md](./BACKUP_OFFSITE.md) — còn chờ cài đặt/diễn tập trên VPS).
- [ ] Xác nhận hệ thống backup DB "đã có" hiện tại là gì, và vai trò của script này.
