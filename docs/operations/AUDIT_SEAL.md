# AUDIT_SEAL — Niêm phong và kiểm tra audit log (P1-08C, P1-08D, P1-08E)

> Thiết kế: `docs/architecture/proposals/P1-08_AUDIT_TAMPER_EVIDENCE.md` (D-2026-12-31-12).
> Trạng thái: cờ **tắt** mặc định. Xuất neo ra ngoài VPS (P1-08F) và tách role DB (P1-08G) **chưa có**.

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

Trước khi có P1-08F, có thể chép dòng `head seq=… digest=…` mà lệnh in ra vào nơi ngoài VPS.

**Sau khi restore:** ghi biên bản với số lô cuối còn lại `N`, rồi chạy `--anchor <file> --restored-after-seq N`. Neo có `seq > N` không khớp được liệt kê là `superseded`. Neo có `seq <= N` vẫn phải khớp. Tham số này làm yếu phép kiểm tra, nên chỉ dùng khi có biên bản restore.

---

## 4. Giới hạn

- Không có neo ngoài VPS thì chủ DB có thể sửa dòng rồi tính lại cả chuỗi, hoặc cắt đuôi, mà lệnh vẫn trả 0. Output luôn in `anchor=none` trong trường hợp này.
- Dòng **chèn thêm** vào ba bảng khoá UUID được niêm phong như dòng thật. Lệnh chưa có mã `AUDIT_MISSING`, vì có đường ghi `release_approvals` không tạo audit: `ApprovalVerifyService` commit biên nhận nhưng bỏ qua audit khi yêu cầu xác minh đã bị thu hồi lease giữa chừng.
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
