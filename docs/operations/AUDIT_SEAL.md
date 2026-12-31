# AUDIT_SEAL — Niêm phong và kiểm tra audit log (P1-08C, P1-08D, P1-08E, P1-08F)

> Thiết kế: `docs/architecture/proposals/P1-08_AUDIT_TAMPER_EVIDENCE.md` (D-2026-12-31-12).
> Trạng thái: cờ **tắt** mặc định. Đã có code xuất neo (P1-08F), **chưa cài** trên VPS. Tách role DB (P1-08G) **chưa có**.

---

## 1. Cách hoạt động

- Khi `AUDIT_SEAL_ENABLED` đúng bằng `"true"`, worker chạy job niêm phong 5 phút một lần (lần đầu sau 60 giây). Cần migration `0065_audit_seals` và PostgreSQL 14 trở lên.
- Mỗi lô chứa digest SHA-256 của tối đa 1.000 dòng (khoảng 4 MiB văn bản) thuộc **một** bảng: `audit_events`, `release_approvals`, `release_manifests` hoặc `hotfix_events`. Các lô nối thành một chuỗi chung trong bảng `audit_seals`.
- Lần chạy đầu niêm phong toàn bộ dòng đang có, tối đa 500 lô mỗi lần chạy; phần còn lại vào lần sau.
- Đường ghi audit không đổi. Tắt cờ thì job dừng, bảng `audit_seals` giữ nguyên.
- Nhiều worker cùng bật cờ vẫn an toàn: worker không giữ được khoá sẽ bỏ qua lượt đó (`status=busy`).

Log của job chỉ có số lô, số dòng, mã lỗi và `id`, không có nội dung audit:

```text
audit seal run: status=ok seals=1 rows=12 more=false
audit seal run failed: NOT_CANONICAL: aidevteam.audit-row.v1: column occurred_at of row id=123
```

`NOT_CANONICAL` nghĩa là có dòng mang thời điểm `infinity` hoặc trước Công nguyên. Job không niêm phong bảng đó cho tới khi có người xử lý; ba bảng còn lại vẫn được niêm phong.

---

## 2. Lệnh kiểm tra

```bash
DATABASE_URL=… pnpm --filter @aidevteam/db admin audit seal verify \
  [--anchor <file>] [--max-lag-minutes N] [--restored-after-seq N]
```

Lệnh chỉ đọc (`REPEATABLE READ READ ONLY`), không ghi audit, chạy được bằng role chỉ có quyền `SELECT`.

| Exit | Nghĩa |
|---|---|
| 0 | Mọi lô khớp |
| 1 | Phát hiện sai lệch, có dòng `finding code=…` |
| 2 | Tham số sai |
| 3 | Không kiểm được: chưa có lô, `canon_version` lạ, file neo hỏng, lỗi DB. Không có nghĩa là dữ liệu an toàn |

| Mã | Nghĩa |
|---|---|
| `ROWS_MISMATCH` | Dòng trong lô bị sửa |
| `ROW_MISSING` | Dòng trong lô bị xoá; in tối đa 20 `id` |
| `ROW_UNCOVERED` | Dòng `audit_events` xuất hiện ở `id` đáng lẽ đã chết (chèn giữa) |
| `CHAIN_BROKEN` | Bảng `audit_seals` bị sửa, thiếu lô, hoặc hai lô phủ cùng một dòng |
| `ANCHOR_MISMATCH` | Digest trong DB khác neo: chuỗi đã bị tính lại |
| `ANCHOR_AHEAD` | Neo có lô mà DB không còn: bị cắt đuôi, hoặc DB vừa restore |
| `SEAL_LAG` | Có dòng chưa niêm phong cũ hơn ngưỡng; chỉ khi có `--max-lag-minutes` |
| `BACKDATED` | Cảnh báo, exit vẫn 0: `occurred_at` cũ hơn lô trước quá 1 giờ. Có thể hợp lệ với giao dịch mở lâu |

**Khi exit 1:** chỉ báo và điều tra (Q7). Không sửa dữ liệu, không chạy `migrate down`; giữ lại output, một bản backup mới và các neo cũ trước khi làm gì khác.

---

## 3. File neo

JSON Lines, mỗi dòng một neo, đúng 5 khoá sau; sai định dạng ở bất kỳ dòng nào thì cả file bị từ chối (exit 3):

```json
{"format":"aidevteam.audit-anchor.v1","seq":"12","seal_digest":"sha256:<64 hex>","sealed_at":"2026-12-31T04:31:22.275576Z","row_count":"7"}
```

Neo chỉ có số lô, digest, thời điểm và số dòng; không có nội dung audit hay dữ liệu cá nhân.

### 3.1 Tạo neo

**Bằng tay:**

```bash
DATABASE_URL=… pnpm --silent --filter @aidevteam/db admin audit seal head > anchor.jsonl
```

Lệnh chỉ đọc, in đúng một dòng neo của lô mới nhất ra stdout; mọi thông báo khác ra stderr, nên file rỗng khi không có neo. Trên VPS chạy qua image api (`UNVERIFIED` trên production):

```bash
sudo docker run --rm --network host --env-file /etc/aidevteam/app.env <API_IMAGE> \
  node node_modules/@aidevteam/db/dist/admin-cli.js audit seal head > anchor.jsonl
```

| Exit | Nghĩa |
|---|---|
| 0 | Đã in neo |
| 2 | Tham số sai |
| 3 | Không đọc được: lỗi DB (`code=42P01` là chưa có bảng `audit_seals`), hoặc lô mới nhất hỏng |
| 4 | Chưa có lô nào (`NO_SEALS`): cờ đang tắt hoặc job chưa chạy lần đầu |

**Hằng ngày, tự động:** `deploy/backup.sh` đọc neo bằng `psql` ngay **trước** khi dump, rồi ghi `aidevteam-<UTC>.anchor.jsonl` và `.sha256` cạnh file dump cùng mốc giờ. Vì vậy bản dump luôn chứa lô được neo.

- Có neo: log `audit anchor ok anchor=… seq=… seal_digest=…`.
- Không có neo: log `WARNING: no audit anchor for this backup reason=…`, backup vẫn thành công. `reason` là `no_seals`, `table_absent`, `query_failed`, `unexpected_output`, `already_exists`, `write_failed` hoặc `checksum_not_written`.
- Tắt cờ sau khi đã có lô thì backup vẫn ghi neo, nhưng `seq` đứng yên. `seq` không tăng trong nhiều ngày là dấu hiệu job không chạy; kiểm tra bằng `verify --max-lag-minutes`.
- File neo không bao giờ bị ghi đè và không bị xoá theo `BACKUP_KEEP`, `OFFSITE_KEEP` hay `-Keep` (khoảng 200 byte mỗi file).

### 3.2 Lưu neo ngoài VPS

| Nơi | Cách làm |
|---|---|
| Máy 1 và Google Drive | `backup-offsite-encrypt.sh` mã hoá neo thành `.anchor.jsonl.age`, `pull-offsite-backup.ps1` kéo về cùng dump. File đã kéo về không bị thay, nên VPS không sửa lại được. Cần cài theo `BACKUP_OFFSITE.md` |
| Báo cáo sau release | `pnpm release:report … --audit-anchor anchor.jsonl`. File phải có đúng một dòng neo hợp lệ, sai thì exit 2. Không truyền thì báo cáo ghi `CHƯA CẤU HÌNH` |

Neo nằm lại trên VPS **không** có giá trị chứng minh trước người chiếm được VPS.

### 3.3 Đối chiếu

1. Giải mã các neo trên máy giữ private key, rồi xoá `key.txt`: `age -d -i key.txt -o <tên>.anchor.jsonl <tên>.anchor.jsonl.age`.
2. Gộp **mọi** neo đang có, cả neo chép từ báo cáo release: `cat *.anchor.jsonl > anchors.jsonl` (tối đa 1 MiB, khoảng 5.000 neo). Chỉ dùng neo mới nhất là chưa đủ: nếu chuỗi đã bị tính lại trước đó thì neo mới nhất được tạo từ chuỗi giả.
3. Chạy `verify --anchor anchors.jsonl`. Trên VPS thêm `-v "$PWD/anchors.jsonl:/tmp/anchors.jsonl:ro"` vào lệnh `docker run` ở mục 3.1; tiến trình trong container phải đọc được file.
4. `anchor=matched` và exit 0: đạt. `ANCHOR_MISMATCH` hoặc `ANCHOR_AHEAD`: xử lý như "Khi exit 1" ở mục 2. Kết quả chỉ để báo, **không** chặn deploy (Q7).

### 3.4 Sau khi restore

Lô tạo sau thời điểm backup đã mất, nên neo mới hơn sẽ báo `ANCHOR_AHEAD`. Làm **trước khi** bật lại worker:

1. Lấy số lô cuối còn lại `N` và digest của nó bằng `audit seal head` trên DB đã restore. Neo cùng mốc giờ với bản dump phải khớp dòng này.
2. Chạy `verify --anchor anchors.jsonl --restored-after-seq N`. Neo có `seq > N` không khớp được liệt kê là `superseded`; neo có `seq <= N` vẫn phải khớp.
3. Ghi biên bản restore: tên file dump, `N`, digest lô `N`, danh sách neo `superseded`.
4. Chuyển các neo `superseded` sang file riêng, giữ lại làm bằng chứng. Những lần sau chạy `verify` với các neo còn lại, **không** kèm `--restored-after-seq`, vì tham số này bỏ qua mọi sai lệch ở `seq > N`, kể cả của neo tạo sau restore.

---

## 4. Giới hạn

- Không có neo ngoài VPS thì chủ DB có thể sửa dòng rồi tính lại cả chuỗi, hoặc cắt đuôi, mà lệnh vẫn trả 0. Output luôn in `anchor=none` trong trường hợp này.
- Dòng **chèn thêm** vào ba bảng khoá UUID được niêm phong như dòng thật. Mã `AUDIT_MISSING` (dòng không có sự kiện audit tương ứng) được hoãn: `ApprovalVerifyService` từng commit biên nhận mà bỏ qua audit khi yêu cầu xác minh bị thu hồi lease giữa chừng. PR #518 sửa đường ghi này; biên nhận ghi trước đó vẫn có thể thiếu audit.
- Dòng chèn ở `id` cao hơn sàn `F` cũng được niêm phong như dòng thật. `F` đi sau lô mới nhất ít nhất hai lô, và đứng yên khi có giao dịch mở lâu **ở bất kỳ DB nào** trong cùng cluster.
- Chèn dòng `audit_events` với `id` rất lớn sẽ kéo `F` vượt lên; khi đó các dòng thật sau này bị báo `ROW_UNCOVERED` và không được niêm phong. Dấu hiệu là số `ROW_UNCOVERED` tăng liên tục.
- Giả định: từ lúc cấp `id` tới lúc giao dịch có transaction ID ngắn hơn 60 giây. Tiến trình dừng lâu hơn ở đúng chỗ đó gây báo nhầm `ROW_UNCOVERED`.
- Đổi cột của bốn bảng trên phải tăng `canon_version`; test `audit-seal.test.ts` báo lỗi khi cột lệch.
- Nâng major PostgreSQL: chạy `verify` trước và sau, vì thứ tự khoá của `jsonb::text` không được cam kết giữa các major version.

---

## 5. Định dạng digest phiên bản 1

- Dòng: mảng JSON `[thẻ, cột 1, cột 2, …]`, mọi giá trị là chuỗi do PostgreSQL xuất hoặc `null`, UTF-8, kết thúc bằng `\n`. Thẻ và thứ tự cột nằm trong `packages/db/src/audit-seal-canon.ts`.
- `rows_digest`: SHA-256 của các dòng nối nhau theo `id` tăng dần.
- `seal_digest`: SHA-256 của mảng `["aidevteam.audit-seal.v1", seq, prev_digest, source, covered, row_ids, row_count, max_id, snap_xmin, snap_xmax, seal_xid, canon_version, rows_digest, sealed_at]`, cùng quy tắc. `covered` viết dạng `"1-4,9-9"`; `row_ids` là các UUID nối bằng dấu phẩy.
- `seal_xid` là transaction ID của chính giao dịch niêm phong, cấp sau khi đã lấy snapshot. Sàn `F` dùng giá trị này thay cho `snap_xmax`, vì `snap_xmax` chỉ là "ID lớn nhất đã xong + 1", không chặn trên được các giao dịch đang mở.
