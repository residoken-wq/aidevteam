# Quay lui 0.17.0 về 0.16.1 bằng cách khôi phục DB

> Owner chọn ngày 01/01/2027: nếu 0.17.0 lỗi, quay lui **cả container lẫn DB**, không chỉ container.
> Dùng bản backup mà `release.sh` tạo ở bước 4, sau gate và trước migrate. **Không bao giờ** chạy `migrate down`.
> Phần DB đã diễn tập ở máy với dữ liệu giả (mục 9). Toàn bộ thao tác trên VPS là `UNVERIFIED`.

## 1. Khi nào dùng, ai quyết định

Chỉ **Owner** quyết định. Từ lúc backup, mọi dữ liệu ghi thêm sẽ **không có** trong DB khôi phục. Mất hoặc sai dữ liệu production là SEV1. Mục tiêu khôi phục: trong 4 giờ.

Mở `result.txt` trong thư mục mới nhất ở `/opt/aidevteam/evidence/` để biết release dừng ở đâu:

| Kết quả | Container đang chạy | DB | Việc cần làm |
|---|---|---|---|
| `GATE_FAILED`, `FEATURE_FLAGS_FAILED`, `BACKUP_FAILED` | 0.16.1 | 0064 | Không cần quay lui |
| `MIGRATE_FAILED` | 0.16.1 | 0064, hoặc lên một phần | Còn 0064: không cần. Đã lên: làm mục 2 đến 7, **cách A** ở bước 6 |
| `DEPLOY_FAILED` | 0.16.1, đã tự quay lui | 0071 | Mục 2 đến 7, **cách A** |
| `SMOKE_FAILED`, `OK` nhưng UAT lỗi | 0.17.0 | 0071 | Mục 2 đến 7, **cách B** |

## 2. Cách làm: đổi tên DB, không đổi cấu hình

DB hiện tại được đổi tên và giữ nguyên. Bản khôi phục mang lại tên cũ `aidevteam`. Nhờ vậy `app.env`, release-env, lịch backup, `.pgpass` và `pg_hba.conf` không phải sửa. Theo runbook cài đặt, hai file cuối ghi đích danh DB `aidevteam`, nên một DB tên khác sẽ bị từ chối kết nối. Muốn dùng tên khác thì xem mục 8.

**2.1.** Mở shell root, nạp lệnh tắt:

```bash
sudo -i
```

```bash
cd /tmp
set -a; . <(grep '^PG' /etc/aidevteam/release-0.16.1.env); set +a
dc() { docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml "$@"; }
pga() { sudo -u postgres psql -X -v ON_ERROR_STOP=1 "$@"; }
OLD=aidevteam_0170_$(date -u +%Y%m%dt%H%M%S); echo "$OLD"
echo "$PGDATABASE $PGUSER"
```

Thấy: `aidevteam aidevteam`. Ghi lại giá trị `OLD`. Mở shell mới thì đặt lại đúng giá trị đó, không tạo giá trị mới.

**2.2.** Giữ bằng chứng trước khi động vào gì:

```bash
/opt/aidevteam/collect-evidence.sh
grep -H '^IMAGE_' /opt/aidevteam/release.env /opt/aidevteam/release.prev.env
EV=$(ls -1d /opt/aidevteam/evidence/*/ | while read -r d; do [ -f "$d/result.txt" ] && echo "$d"; done | tail -1); echo "$EV"; cat "$EV/result.txt"; grep -h 'Backup OK' "$EV/steps.log"
```

Thấy: dòng `Backup OK: file=aidevteam-….dump sha256=…`. Giờ trong tên file (UTC) phải là giờ của buổi release.

**2.3.** Cất riêng bản backup, để lịch giữ 14 bản không xoá mất:

```bash
F=$(grep 'Backup OK' "$EV/steps.log" | grep -o 'aidevteam-[0-9TZ]*\.dump' | head -1); echo "$F"
install -d -m 700 /var/backups/aidevteam-giu
cp -a /var/backups/aidevteam/$F /var/backups/aidevteam/$F.sha256 /var/backups/aidevteam-giu/
(cd /var/backups/aidevteam-giu && sha256sum -c $F.sha256)
```

Thấy: đúng tên file ở 2.2, rồi `OK`.

## 3. Dừng mọi nơi ghi dữ liệu

**3.1.** Trên **VPS runner**:

```bash
sudo systemctl list-units 'aidevteam-remote-worker*'
sudo systemctl stop 'aidevteam-remote-worker*'
```

**3.2.** Trên VPS production. Từ đây người dùng không vào được app.

```bash
dc stop web api worker notifier
dc ps -a
pga -d postgres -c "SELECT pid, usename, application_name, client_addr FROM pg_stat_activity WHERE datname = 'aidevteam'"
```

Thấy: 4 dịch vụ `exited`, và **0 dòng** kết nối. Còn kết nối thì đóng phiên `psql` hoặc chờ backup đang chạy xong. Nếu làm gần 02:30 sáng, chú ý lịch backup đêm.

**Hoàn tác tới đây:** `dc start api worker notifier web`, rồi trên VPS runner `sudo systemctl start` đúng các unit đã dừng. Chưa mất gì.

**3.3.** Sao lưu cả DB hiện tại, phòng khi cần lấy lại dữ liệu:

```bash
BACKUP_DIR=/var/backups/aidevteam-giu /opt/aidevteam/backup.sh
```

Thấy: `backup ok file=…`. Cảnh báo `no audit anchor` là bình thường nếu chưa bật niêm phong audit.

## 4. Xem dữ liệu nào sẽ mất

Các dòng ghi sau lúc backup, đếm theo loại thao tác. `T0` là giờ UTC lấy từ tên file backup.

```bash
T0=$(echo "$F" | sed -E 's/^aidevteam-(....)(..)(..)T(..)(..)(..)Z.*/\1-\2-\3 \4:\5:\6+00/'); echo "$T0"
psql -w -X -c "SELECT action, count(*), max(occurred_at) FROM audit_events WHERE occurred_at > '$T0' GROUP BY 1 ORDER BY 2 DESC"
```

Danh sách đủ theo bảng có ở bước 5.3. Thường mất:

- đăng nhập, task, ticket, tin nhắn, tài liệu tạo hoặc sửa sau backup;
- run của agent và chi phí AI. **Trần chi phí tháng sẽ tính thiếu** phần này;
- bản ghi deploy của 0.17.0, và trạng thái thao tác release sau backup.

Biên nhận duyệt, manifest và train tạo **trước** backup vẫn còn. Email đã gửi, PR đã tạo và chi phí AI đã phát sinh thì không quay lại được.

**Điểm dừng:** Owner đọc danh sách, xác nhận chấp nhận mất rồi mới sang mục 5.

## 5. Đổi tên và khôi phục

**5.1.** Đổi tên DB của 0.17.0, khoá ghi, tạo DB mới rỗng. DB mới phải thuộc role **`aidevteam`**.

```bash
pga -d postgres -c "ALTER DATABASE aidevteam RENAME TO $OLD"
pga -d postgres -c "ALTER DATABASE $OLD SET default_transaction_read_only = on"
pga -d postgres -c "CREATE DATABASE aidevteam OWNER aidevteam" -c "REVOKE ALL ON DATABASE aidevteam FROM PUBLIC"
```

Thấy: `ALTER DATABASE` 2 lần, `CREATE DATABASE`, `REVOKE`. Báo `is being accessed by other users` thì quay lại 3.2. Khoá ghi chỉ chặn ghi nhầm, người có quyền vẫn tắt được.

**5.2.** Khôi phục, chạy bằng role `aidevteam` lấy từ release-env:

```bash
echo "$PGUSER"; /opt/aidevteam/restore.sh --file /var/backups/aidevteam-giu/$F --target-db aidevteam --yes
```

Thấy: `aidevteam`, rồi `restore ok target=aidevteam schema_version=0064`.

> **Không chạy `restore.sh` bằng `postgres`.** Script không giữ chủ sở hữu, nên người chạy sẽ sở hữu mọi bảng. Diễn tập cho thấy khi đó app bị `permission denied for table audit_events`.

Lỗi giữa chừng thì DB mới vẫn rỗng, sửa nguyên nhân rồi chạy lại.

**5.3.** Kiểm tra:

```bash
cat > /tmp/dem.sql <<'SQL'
SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;
SQL
chmod 644 /tmp/dem.sql
pga -At -d aidevteam -f /tmp/dem.sql > /tmp/dem-moi.txt
pga -At -d "$OLD" -f /tmp/dem.sql > /tmp/dem-cu.txt
wc -l /tmp/dem-moi.txt; diff /tmp/dem-cu.txt /tmp/dem-moi.txt
```

Thấy: 69 bảng. Mỗi dòng `<` là bảng ở DB 0.17.0, `>` là bảng đã khôi phục; chênh lệch là số dòng bị mất. Lệnh không thấy dòng bị **sửa**, chỉ thấy thêm bớt. Giữ 2 file này làm bằng chứng.

```bash
psql -w -X -At -c "SELECT max(version), count(*) FROM schema_migrations"
psql -w -X -At -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner <> 'aidevteam'"
psql -w -X -At -c "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal"
psql -w -X -c "BEGIN; UPDATE audit_events SET action='x.test' WHERE id=(SELECT max(id) FROM audit_events); ROLLBACK"
```

Thấy lần lượt: `0064|64`, `0`, `40`, và lỗi `audit_events is append-only: UPDATE is not allowed`. Lỗi cuối là **đúng**: audit vẫn được bảo vệ.

**Hoàn tác mục 5** (bỏ việc quay lui, dùng lại DB 0.17.0):

```bash
pga -d postgres -c "ALTER DATABASE aidevteam RENAME TO aidevteam_bo_$(date -u +%H%M%S)"
pga -d postgres -c "ALTER DATABASE $OLD RESET default_transaction_read_only" -c "ALTER DATABASE $OLD RENAME TO aidevteam"
dc start api worker notifier web
```

Sau khi 0.16.1 đã chạy trên DB khôi phục và có người dùng, hoàn tác lại làm mất dữ liệu mới. Khi đó phải hỏi Claude.

## 6. Khởi động 0.16.1

Xem lại hai dòng `IMAGE_API` ở 2.2. Image của 0.16.1:

- api: `sha256:16ed4b9b1a64d45831843bcbda6dc5d7f90d891db37321b1bca17760215211d7`
- web: `sha256:6d63d3dcb7c9c078aec7698fc5201358fa25063d510ecc5c352e17257eaedd42`

**Cách A: `release.env` đã là 0.16.1** (`MIGRATE_FAILED`, `DEPLOY_FAILED`):

```bash
dc up -d --force-recreate
```

Sau `MIGRATE_FAILED`, **không** dùng `deploy.sh --rollback`: `release.prev.env` lúc đó còn là 0.16.0.

**Cách B: `release.env` là 0.17.0 và `release.prev.env` là 0.16.1:**

```bash
DEPLOY_DIR=/opt/aidevteam /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
```

Thấy: `action=rollback result=OK`.

Cả hai file đều không phải 0.16.1 thì dừng, báo Claude.

## 7. Kiểm tra và mở lại

```bash
grep '^IMAGE_' /opt/aidevteam/release.env; dc ps
curl -s http://127.0.0.1:3001/health/ready; echo
dc logs --tail=50 api worker notifier | grep -iE 'failed|error'
bash /opt/aidevteam/smoke.sh --api-url http://127.0.0.1:3001 --web-url "http://$(sed -n 's/^WEB_PUBLISH_ADDR=//p' /opt/aidevteam/host.env):3301"
```

Thấy: image 0.16.1, 4 dịch vụ `running`, `"status":"ok"`, không có lỗi, smoke không có `FAIL`. Đăng nhập thử, mở một project và một ticket.

Sau đó bật lại runner trên VPS runner: `sudo systemctl start aidevteam-remote-worker` (hoặc đúng các unit đã dừng ở 3.1).

**Việc tiếp theo**

1. Gửi Claude: kết quả mục 7, hai file đếm dòng, giá trị `OLD`. Claude soạn postmortem.
2. **Bản ghi deploy:** DB 0064 không có bảng này. Không chạy `release deployment withdraw`. Bản ghi của 0.17.0 chỉ còn trong DB `OLD`.
3. **Webhook:** sự kiện GitHub trong lúc dừng bị lỗi. GitHub không tự gửi lại; cần thì bấm Redeliver trong 3 ngày.
4. **Phát hành lại cần hồ sơ mới, khung mới, duyệt mới.** Train 17:00 cũ vẫn gắn manifest 0.17.0 trong DB khôi phục. Migration 0065 đến 0071 trở lại trạng thái chờ chạy, nên hồ sơ mới phải liệt kê đủ.
5. **Niêm phong audit:** ở 0064 chưa có. Nếu đã bật trong 0.17.0, giữ các file neo làm bằng chứng, đừng xoá; xem [AUDIT_SEAL.md](./AUDIT_SEAL.md) §3.4.
6. **Giữ DB `OLD`** tới khi postmortem xong và Owner đồng ý xoá. Lấy lại dữ liệu từ đó là việc riêng, cần kế hoạch riêng.
7. Backup đêm kế tiếp: kiểm tra `/var/log/aidevteam-backup.log` có `backup ok`.

## 8. Nếu buộc phải dùng tên DB khác

Phải đổi **đủ** các chỗ sau, thiếu một chỗ là app không chạy hoặc backup nhầm DB:

| Chỗ | Đổi gì |
|---|---|
| `pg_hba.conf` | Thêm 2 dòng cho DB mới (địa chỉ VPS và mạng container), rồi `SELECT pg_reload_conf()` |
| `.pgpass` của root, hoặc file `PGPASSFILE` | Thêm dòng cho DB mới |
| `/etc/aidevteam/app.env` | Tên DB trong `DATABASE_URL`, **trước khi** khởi động 0.16.1 |
| `/etc/aidevteam/release-*.env` | `PGDATABASE` ở mọi file còn dùng |
| `/etc/cron.d/aidevteam-backup` | `PGDATABASE` |
| Script kéo backup ra ngoài, shell đang mở | Kiểm tra tên DB |

Sau đó `dc up -d --force-recreate`, vì `restart` không nạp lại `app.env`.

## 9. Kết quả diễn tập (01/01/2027)

Máy cục bộ, PostgreSQL 16.16, client 16 trong container, role không phải superuser. Dữ liệu giả: 200.001 dòng audit, DB 32 MB.

| Việc | Kết quả |
|---|---|
| `backup.sh` ở 0064 | Đạt, 4,3 giây. Cảnh báo `table_absent` như dự kiến |
| Migrate 0065 đến 0071 và ghi thêm dữ liệu | Đạt, 7,7 giây |
| Đổi tên khi còn một kết nối | Bị từ chối, như mong muốn |
| Đổi tên khi không còn kết nối | Đạt, dưới 0,1 giây |
| `restore.sh` vào DB rỗng, role của app | Đạt, 10,5 và 25,7 giây (2 lần) |
| `restore.sh` lần hai vào DB đã có dữ liệu | Bị từ chối, như mong muốn |
| `restore.sh` bằng superuser | Chạy xong nhưng role của app **không đọc được bảng** |
| So số dòng cả 69 bảng trước backup và sau khôi phục | Khớp hết |
| Phiên bản, chủ sở hữu, trigger, chặn sửa audit | 0064, đúng chủ, 40 trigger, chặn được |
| `api` 0.16.1 build từ nguồn, trên DB khôi phục | `/health/ready` trả 200 |
| Khoá ghi DB cũ | Lệnh ghi bị từ chối |
| Hoàn tác đổi tên | Đạt, DB trở lại 0071 |

Thời gian chỉ cho biết cỡ độ lớn. DB production lớn hơn thì lâu hơn.

`UNVERIFIED`: dừng và bật Docker, `deploy.sh --rollback` với image thật, `worker` và `notifier` trên DB khôi phục, runner từ xa, cấu hình thật của `pg_hba.conf` và `.pgpass`, dung lượng đĩa cho hai DB. Nên kiểm tra trước release:

```bash
df -h /var/lib/postgresql /var/backups; sudo -u postgres psql -Atc "SELECT pg_size_pretty(pg_database_size('aidevteam'))"
```
