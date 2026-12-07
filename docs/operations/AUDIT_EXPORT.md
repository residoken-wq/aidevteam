# AUDIT_EXPORT — Lịch release, Audit Explorer & Xuất biên nhận approval bất biến (P7-05)

> Tài liệu vận hành cho các endpoint chỉ đọc: `GET /releases/calendar`, `GET /audit/search`, và `GET /approvals/receipts/export`.

---

## 1. Nguyên tắc an toàn & tuân thủ O-07

1. **Chỉ đọc, không ghi quyết định (O-07):**
   - Không có nút duyệt, không có `<form method="post">`, không có endpoint ghi approval trên web hay API.
   - Quyết định duyệt release vẫn chỉ đến từ comment `/approve-uat <digest>` hoặc `/approve-production <digest>` trên PR GitHub đã được backend xác minh.
2. **Bản xuất chỉ là bản sao lưu trữ:**
   - File JSON/CSV xuất từ `GET /approvals/receipts/export` mang ghi chú `"Bản sao để lưu trữ. Không phải nguồn approval."`.
   - **Không** được dùng bản xuất làm nguồn approval hay đầu vào cho gate deploy (`admin release gate` luôn đọc trực tiếp từ PostgreSQL `release_approvals` và `release_manifests`).
3. **Phân quyền (`audit:read` cho export và search):**
   - `GET /releases/calendar` yêu cầu `approval:read` và tự động giới hạn theo `project_assignments` nếu role không có quyền đọc toàn org (`hasOrgWideAccess(roles, "read") === false`).
   - `GET /audit/search` và `GET /approvals/receipts/export` yêu cầu `audit:read` (**chỉ `org_admin`**). Lý do: bản xuất bao gồm toàn bộ biên nhận approval của cả tổ chức (org) lấy từ session.
4. **Không lộ dữ liệu nhạy cảm / nội bộ:**
   - `GET /audit/events`, `GET /audit/events/:id` và `GET /audit/search` **không** chọn và **không** trả `metadata`, `actor_user_id`, hay `request_id`.
   - `GET /releases/calendar` **không** trả `canonical_json` của manifest, **không** trả `severity_justification` hay `evidence` của hotfix, và **không** trả `metadata`.
   - Cột `policy_version` không tồn tại trên bảng `release_approvals` (đã kiểm tra migration `0001_init` và `0032_release_approval_receipts`), nên không xuất hiện trong bản xuất.

---

## 2. Lịch release (`GET /releases/calendar`)

- Query: `?month=YYYY-MM[&project=<slug>]` (mặc định: tháng hiện tại theo `Asia/Ho_Chi_Minh`).
- Cửa sổ hợp lệ: 24 tháng gần nhất theo `Asia/Ho_Chi_Minh` (`[current-23, current]`). Ngoài khoảng → `422`.
- Múi giờ cắt ngày/tháng: `Asia/Ho_Chi_Minh` (`UTC+7`, không DST). Ví dụ `2026-11-30T17:30:00Z` thuộc ngày `2026-12-01`.

---

## 3. Trình duyệt audit (`GET /audit/search`)

- Query (đều tùy chọn):
  - `action`: tiền tố khớp regex `^[a-z0-9_.]{1,64}$`.
  - `actor`: GitHub user ID số nguyên dương.
  - `target_type`: chuỗi tối đa 64 ký tự.
  - `from` / `to`: ISO-8601 có múi giờ hoặc `YYYY-MM-DD` (hiểu theo ngày `Asia/Ho_Chi_Minh`); tối đa **92 ngày**.
  - `before_id`: con trỏ phân trang theo `id DESC` (`id < before_id`).
  - `limit`: `1..200` (mặc định `50`).
- **Cách lọc tiền tố `action`:**
  - Dùng truy vấn tham số hoá `action LIKE $n || '%' ESCAPE '\'`, trong đó giá trị `$n` đã qua hàm `escapeLikePrefix` để escape `\`, `%`, và `_` thành `\\`, `\%`, `\_`.
  - Chuỗi có ký tự ngoài `^[a-z0-9_.]{1,64}$` (như `%`) bị từ chối ở tầng validation (`422`), và ký tự `_` hợp lệ trong tên action (như `approval.receipts_`) chỉ khớp ký tự `_` literal.

---

## 4. Xuất biên nhận bất biến (`GET /approvals/receipts/export`)

- Query: `?format=json|csv&from=<ISO|YYYY-MM-DD>&to=<ISO|YYYY-MM-DD>[&project=<slug>]`
- Headers trả về:
  - `Content-Disposition: attachment; filename="approval-receipts-<org_slug>-<from>-<to>.<ext>"`
  - `Cache-Control: no-store`
- **Giới hạn dòng (fail closed):** tối đa **10.000** dòng mỗi lần xuất. Nếu vượt quá → trả `422` kèm thông báo thu hẹp khoảng thời gian, **không** cắt im lặng và **không** ghi audit export.
- **Audit mỗi lần xuất thành công:** ghi **một** event `approval.receipts_exported` vào `audit_events` với `metadata` chỉ gồm `format`, `row_count`, `range` (tuyệt đối không ghi nội dung các dòng).
- Thứ tự dòng cố định: `ORDER BY decided_at ASC, id ASC`.

### 4.1 Thuật toán JSON chuẩn hoá & `export_meta.sha256`

File JSON gồm `{ "export_meta": { ... }, "rows": [ ... ] }`.
`export_meta.sha256` là mã băm **SHA-256** (64 ký tự hex viết thường) của mảng `rows` sau khi tuần tự hoá JSON chuẩn hoá:

1. Dữ liệu đầu vào là mảng `rows` (đúng thứ tự trong file JSON).
2. Mọi object được tuần tự hoá với **khoá sắp xếp tăng dần theo Unicode code point** (tương ứng thứ tự ASCII cho mọi trường của biên nhận), bỏ qua thuộc tính `undefined`.
3. Không chèn khoảng trắng sau dấu `,` hoặc `:` (`separators=(',', ':')`).
4. Mã hoá **UTF-8** không BOM, sau đó tính `SHA-256` hex chữ thường.

#### Owner tự kiểm chứng lại bằng Python 3 hoặc Node.js

**Python 3:**
```bash
python3 -c '
import hashlib, json, sys
doc = json.load(open(sys.argv[1], "r", encoding="utf-8"))
canon = json.dumps(doc["rows"], sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
actual = hashlib.sha256(canon).hexdigest()
expected = doc["export_meta"]["sha256"]
print("expected:", expected)
print("actual:  ", actual)
assert actual == expected, "SHA-256 MISMATCH"
print("OK")
' approval-receipts-org-test-a-2026-12-01-2026-12-07.json
```

**Node.js:**
```bash
node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const canon = (v) => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
};
const doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const actual = crypto.createHash("sha256").update(canon(doc.rows), "utf8").digest("hex");
console.log({ expected: doc.export_meta.sha256, actual, match: actual === doc.export_meta.sha256 });
if (actual !== doc.export_meta.sha256) process.exit(1);
' approval-receipts-org-test-a-2026-12-01-2026-12-07.json
```

### 4.2 Định dạng CSV an toàn

- Chuẩn **RFC 4180**: ngăn cách trường bằng `,`, kết thúc dòng bằng `\r\n`, quote bằng `"` (escape `"` thành `""`) khi giá trị chứa `,`, `"`, `\r`, hoặc `\n`.
- **Chống CSV formula injection:** mọi ô có chuỗi bắt đầu bằng `=`, `+`, `-`, `@`, tab (`\t`), hoặc CR (`\r`) đều được thêm tiền tố `'` trước khi quote.
