# Đề xuất thiết kế: phát hiện sửa đổi audit log (P1-08B)

| Thuộc tính | Giá trị |
|---|---|
| Trạng thái | `ACCEPTED` (D-2026-12-31-12). Q6 chọn B, xem mục 4.6; các câu khác theo đề xuất |
| Ngày | 31/12/2026 |
| Phạm vi | Chỉ thiết kế. Chưa có code, migration hay thay đổi cấu hình |
| Lý do | Acceptance của P1-08: "Actions logged; tamper-evident controls specified". Vế sau chưa có |
| Liên quan | R-16, R-33 (`docs/governance/RISKS.md`), T-14 (`docs/operations/THREAT_MODEL.md:40`) |

## 1. Tóm tắt để quyết định

**Đề xuất: B + neo ngoài VPS trước, C sau.**

1. **B, niêm phong theo lô:** một job nền 5 phút/lần băm các dòng audit đã commit thành lô, lô sau chứa digest lô trước. Không đổi bảng `audit_events`, không thêm việc cho đường ghi.
2. **Neo ngoài VPS:** đưa digest lô mới nhất vào file nhỏ được kéo về cùng backup hằng ngày, và vào báo cáo mỗi release. Không cần secret mới.
3. **C, tách role DB (đóng R-16):** ứng dụng không còn là chủ bảng. Cần một mật khẩu DB mới và sửa quy trình migrate, nên làm thành task riêng.

**Giới hạn phải biết trước khi duyệt:**

- Chuỗi hash nằm cùng DB **không** ngăn được người sở hữu DB: họ sửa dòng rồi tính lại toàn bộ chuỗi. Chỉ digest đã nằm **ngoài** VPS mới tố cáo được việc này.
- Dòng ghi **sau neo gần nhất** vẫn sửa được mà không lộ trước người sở hữu DB (tối đa khoảng 24 giờ nếu neo hằng ngày).
- Không thiết kế nào ở đây phát hiện được nội dung **sai ngay từ lúc ghi**, hoặc sự kiện không bao giờ được ghi.
- Đây là **phát hiện**, không phải ngăn chặn. Phần ngăn chặn là C.

## 2. Hiện trạng trong code

### 2.1 Bảng và trigger

| Nội dung | Vị trí |
|---|---|
| Bảng `audit_events` (10 cột, `id` là `GENERATED ALWAYS AS IDENTITY`); chưa migration nào đổi cấu trúc sau `0001` | `packages/db/migrations/0001_init.up.sql:69-80`, `packages/db/src/schema.ts:136` |
| Hàm `forbid_mutation()` và trigger chặn UPDATE/DELETE/TRUNCATE trên `audit_events`, `release_approvals` | `0001_init.up.sql:102-117` |
| `release_manifests` bất biến | `0031_release_manifests.up.sql:23-29` |
| `hotfix_events` bất biến; `hotfixes` chặn DELETE/TRUNCATE | `0034_hotfixes.up.sql:197-211` |
| `run_events`: chỉ cho xoá dòng > 30 ngày khi bật biến phiên `aidevteam.run_events_purge` | `0058_run_tool_approvals_events.up.sql:62-76` |

### 2.2 Nơi ghi `audit_events`

| Đường ghi | Vị trí | Giao dịch |
|---|---|---|
| `writeAudit()` | `apps/api/src/audit.ts:16` | Khoảng 157 lời gọi: khoảng 70 dùng client đang trong tay người gọi (thường là giao dịch nghiệp vụ), khoảng 87 dùng pool, tức là commit riêng |
| INSERT trực tiếp trong API | `apps/api/src/org/members.controller.ts:149`, `:232` | Cùng giao dịch |
| CLI | `packages/db/src/admin.ts:102` (`audit()`), `:373`, `:3792`, `:3870`, `:4287`, `:4413`, `:4447`; `packages/db/src/allowlist.ts:21`, `:47` | Theo từng lệnh |
| Job dọn dữ liệu | `packages/db/src/run-events-retention.ts:96`, `support-retention.ts:166`, `worker-instance-retention.ts:134` | Theo từng job |
| Trigger DB | `0058_run_tool_approvals_events.up.sql:103` | Trong giao dịch đổi `agent_runs` |

Hai hệ quả cho thiết kế:

- Có nhiều đường ghi, gồm cả trigger SQL, nên **không** thể đặt logic băm trong `writeAudit()`.
- Với lời gọi qua pool, tiến trình chết giữa nghiệp vụ và audit thì mất sự kiện. Đây là lỗ hổng về đầy đủ, nằm ngoài đề xuất này.

Biên nhận approval, manifest và hotfix đều có ghi audit kèm theo. Ví dụ `release.approval_recorded` chép digest và `target_sha` (`apps/api/src/release-approvals/approval-verify.service.ts:401`). Vì vậy niêm phong `audit_events` đã bảo vệ gián tiếp phần này.

### 2.3 Ai sửa được audit hôm nay

`deploy/release.sh:747` chạy migrate bằng cùng `APP_ENV_FILE` với ứng dụng, nên theo repo, **role của ứng dụng cũng là role chạy migration, tức chủ bảng**. Role thật trên production: `UNVERIFIED`.

| Tác nhân | Trigger hiện tại chặn được? |
|---|---|
| Lỗi code, SQL injection chỉ chạy được UPDATE/DELETE | Có |
| Kẻ chiếm tiến trình `api`/`worker`, hoặc có chuỗi kết nối DB | **Không.** Chủ bảng tắt trigger, sửa, bật lại (E8) |
| Người có quyền root trên VPS hoặc superuser DB | **Không** |
| Người chèn dòng giả hoặc lùi ngày `occurred_at` | **Không.** Trigger không kiểm tra INSERT; `OVERRIDING SYSTEM VALUE` còn cho chọn `id` (E6) |
| Người sửa file backup trên VPS | Một phần: `restore.sh` so `.sha256`, nhưng file đó nằm cùng thư mục |

## 3. Các phương án

| | A. Chuỗi hash từng dòng (trigger) | **B. Niêm phong theo lô (job)** | C. Tách role DB |
|---|---|---|---|
| Bản chất | Phát hiện | Phát hiện | Ngăn chặn |
| Chi phí ghi | Mọi giao dịch có audit phải xếp hàng tới khi giao dịch trước **commit** | Không thêm gì vào INSERT | Không đáng kể |
| Cửa sổ chưa bảo vệ | Không có trong DB; vẫn phụ thuộc neo | Chu kỳ job; với chủ DB là chu kỳ neo | Không có, đối với role ứng dụng |
| Chống chủ DB / root VPS | Chỉ khi có neo ngoài | Chỉ khi có neo ngoài | Không |
| Thay đổi | Cột mới + trigger trên bảng nóng | Bảng mới, job, CLI | Role, mật khẩu mới, quy trình deploy và restore |

**Vì sao không chọn A:**

- Mỗi dòng cần hash của dòng trước, nên phải giữ khoá từ lúc INSERT tới lúc COMMIT. Audit nằm trong giao dịch nghiệp vụ, nên các nghiệp vụ không liên quan cũng chờ nhau và có thêm nguy cơ deadlock. Thử nghiệm nhỏ (E12): 320 giao dịch trên 8 kết nối mất khoảng 0,9 giây khi không có chuỗi và khoảng 4,7 giây khi có.
- Không giữ khoá thì hai giao dịch đồng thời đọc cùng một "dòng trước", chuỗi bị rẽ nhánh.
- `id` không dùng làm thứ tự được: giao dịch có `id` nhỏ có thể commit sau (E1), rollback để lại lỗ (E2, [tài liệu sequence](https://www.postgresql.org/docs/16/functions-sequence.html)).
- Dù trả các chi phí đó, A vẫn cần neo ngoài như B.

**Merkle hay digest phẳng:** Merkle chỉ hơn khi cần chứng minh một dòng mà không đưa ra các dòng khác. Hiện không có nhu cầu này, nên chọn digest phẳng, lô tối đa 1.000 dòng.

### Nơi neo digest

| Nơi | Secret mới | Đánh giá |
|---|---|---|
| **N1. File neo kéo về máy ngoài VPS cùng backup** | Không | **Chọn.** Máy ngoài chủ động kéo và bỏ qua file đã có (`deploy/windows/pull-offsite-backup.ps1`), nên VPS không ghi đè được bản cũ. Neo được mã hoá `age` như bản dump (D-2026-12-04-04). Phụ thuộc việc cài đặt R-33 (chưa đóng) |
| **N2. Ghi vào báo cáo sau release (PR trong repo)** | Không | **Chọn.** Có lịch sử Git và người review; chạy được ngay cả khi R-33 chưa xong. Chỉ dày bằng nhịp release |
| N3. Chính bản dump `.age` | Không | Có sẵn nhưng yếu: chỉ giữ 14 bản, cần private key của Owner để đọc |
| N4. Job tự đẩy lên GitHub, dịch vụ dấu thời gian, kho WORM | Có, hoặc thêm phụ thuộc mạng | Để sau. Token đặt trên VPS cũng rơi vào tay kẻ chiếm VPS |

Neo chỉ gồm số lô, digest, thời điểm và số dòng; không có nội dung audit hay dữ liệu cá nhân.

## 4. Thiết kế đề xuất (B)

### 4.1 Bảng (phác thảo, chưa phải migration)

```sql
-- NNNN_audit_seals.up.sql
CREATE TABLE audit_seals (
  seq           bigint PRIMARY KEY CHECK (seq > 0),
  prev_digest   text UNIQUE CHECK (prev_digest ~ '^sha256:[0-9a-f]{64}$'),   -- NULL chỉ ở seq 1
  covered       int8multirange NOT NULL CHECK (NOT isempty(covered)),        -- đúng các id thuộc lô
  row_count     integer NOT NULL CHECK (row_count BETWEEN 1 AND 1000),
  max_id        bigint NOT NULL,
  snap_xmin     xid8 NOT NULL,
  snap_xmax     xid8 NOT NULL,
  seal_xid      xid8 NOT NULL,   -- ID giao dịch của chính lần niêm phong, cấp sau khi lấy snapshot (xem 4.3)
  canon_version smallint NOT NULL,
  rows_digest   text NOT NULL CHECK (rows_digest ~ '^sha256:[0-9a-f]{64}$'),
  seal_digest   text NOT NULL UNIQUE CHECK (seal_digest ~ '^sha256:[0-9a-f]{64}$'),
  sealed_at     timestamptz NOT NULL,
  CHECK ((seq = 1) = (prev_digest IS NULL))
);
-- + hai trigger dùng forbid_mutation() (UPDATE/DELETE và TRUNCATE), như audit_events

-- NNNN_audit_seals.down.sql
DROP TABLE IF EXISTS audit_seals;   -- mất chuỗi trong DB; các neo ngoài vẫn còn; audit_events không bị chạm
```

### 4.2 Tuần tự hoá chuẩn, phiên bản 1

Mỗi dòng audit là một mảng JSON 11 phần tử, mỗi phần tử là chuỗi hoặc `null`, theo thứ tự cố định:

`"aidevteam.audit-row.v1"`, `id`, `org_id`, `actor_user_id`, `actor_github_user_id`, `action`, `target_type`, `target_id`, `request_id`, `metadata`, `occurred_at`

| Quy tắc | Lý do |
|---|---|
| PostgreSQL đổi mọi cột sang text; Node không đi qua `Date` hay `Number` | `Date` của JavaScript chỉ có mili giây; số lớn trong JSON mất chính xác |
| `occurred_at`: `to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` | Đủ micro giây, không phụ thuộc `TimeZone`/`DateStyle` (E5) |
| `metadata`: dùng nguyên `metadata::text` | `jsonb` đã bỏ khoảng trắng và khoá trùng ([tài liệu](https://www.postgresql.org/docs/16/datatype-json.html)). Parse lại cho cùng text trên PG 16 (E5). Thứ tự khoá là chi tiết cài đặt, **không** được tài liệu cam kết giữa các major version |
| `JSON.stringify`, UTF-8, kết thúc bằng `\n` | Phân biệt `null` với chuỗi rỗng, không nhập nhằng ranh giới trường |
| `occurred_at` là `infinity` → dừng với lỗi | `to_char` trả NULL (E5), không được băm như giá trị trống |

- `rows_digest` = SHA-256 của các dòng nối nhau theo `id` tăng dần.
- `seal_digest` = SHA-256 của mảng `["aidevteam.audit-seal.v1", seq, prev_digest, covered, row_count, max_id, snap_xmin, snap_xmax, seal_xid, canon_version, rows_digest, sealed_at]`, cùng quy tắc; `covered` viết dạng `"1-4,9-10"`.

Vector kiểm tra (Node và Python cho cùng kết quả):

```text
["aidevteam.audit-row.v1","1","00000000-0000-4000-8000-000000000001",null,"1001","test.example","org","Học viên Test 01\n",null,"{\"a\": 1.0, \"bb\": \"x\"}","2026-12-31T04:31:22.275576Z"]
sha256 (kèm \n cuối) = 11e4cb0f5eddb71cbc4f6474cb17e6ed7484aac60026a50932e73f11bc2b6e27
```

Đổi cột hoặc quy tắc thì tăng `canon_version`. Lô cũ luôn được kiểm theo phiên bản của nó; phiên bản lạ → fail closed. Nâng major PostgreSQL phải chạy `verify` trước và sau.

### 4.3 Thuật toán niêm phong và dòng chưa commit

Nguyên tắc: **lô ghi rõ tập `id` nó chứa**, không tuyên bố "mọi id tới N". Dòng commit muộn vào lô sau; lỗ do rollback nằm ngoài `covered`.

1. Lấy khoá advisory cấp **phiên**, rồi mới `BEGIN ISOLATION LEVEL REPEATABLE READ`. Snapshot cố định từ câu lệnh đầu tiên ([tài liệu](https://www.postgresql.org/docs/16/transaction-iso.html)), nên lấy khoá bên trong giao dịch có thể dùng snapshot cũ.
2. Tính **sàn** `F`: mọi `id` ≤ F chưa được phủ là lỗ đã chết.
3. Chọn các dòng nhìn thấy có `id > F`, chưa thuộc lô nào, theo `id`, tối đa 1.000. Không có dòng nào thì không tạo lô.
4. Tính digest, ghi lô kèm `xmin`/`xmax` của snapshot và `seal_xid`. Lặp tới khi hết dòng.

**Cách tính `F`.** Theo [tài liệu](https://www.postgresql.org/docs/16/functions-info.html), mọi giao dịch có ID nhỏ hơn `xmin` của snapshot đã commit và nhìn thấy được, hoặc đã rollback. Gọi `m` là lô gần nhất, `j` là lô bất kỳ có lô mốc sau nó, ký hiệu `j+1`:

> Nếu `snap_xmin(m) ≥ seal_xid(j+1)` thì mọi giao dịch bắt đầu trước lô `j+1` đã kết thúc trước lô `m`. Khi đó `F` = số nhỏ hơn giữa `max_id` lớn nhất tính tới lô `j` và `max_id` của chính lô `m`.

Hai điểm chỉnh khi triển khai (P1-08D):

- Dùng `seal_xid` thay cho `snap_xmax`: `snap_xmax` chỉ là "ID lớn nhất đã xong + 1", nên giao dịch đang mở có thể mang ID lớn hơn.
- Chặn trên bởi `max_id` của lô `m`: lô `m` đọc theo thứ tự `id` và có thể dừng ở giới hạn số dòng hoặc số byte, nên không kết luận được gì về `id` lớn hơn.

- Dùng `j+1` thay vì `j` vì `nextval` cấp `id` **trước khi** giao dịch có transaction ID (E3). Có một khoảng rất ngắn mà `id` đã cấp nhưng snapshot chưa thấy giao dịch. Lùi một lô che được khoảng này, với giả định nó ngắn hơn 60 giây: `j+1` phải là lô đầu tiên có `sealed_at` cách lô `j` ít nhất 60 giây, vì khi xử lý hàng tồn job tạo nhiều lô liền nhau.
- Job **không** niêm phong dòng xuất hiện dưới `F`. `verify` báo đó là dòng chèn (E11).
- Giao dịch ghi mở lâu hoặc prepared transaction giữ `xmin` lại: `F` không tăng, nhưng các dòng khác vẫn được niêm phong. Hậu quả chỉ là phát hiện chèn chậm hơn.

Đã cân nhắc `LOCK TABLE ... IN SHARE MODE` để chờ hết người ghi: đơn giản hơn nhưng xung đột với mọi INSERT ([tài liệu](https://www.postgresql.org/docs/16/explicit-locking.html)), một giao dịch treo sẽ chặn đường ghi. Không chọn.

### 4.4 Lệnh kiểm tra

```text
admin audit seal verify [--anchor <file>] [--max-lag-minutes N] [--restored-after-seq N]
```

`admin audit seal head` (P1-08F) in neo của lô mới nhất: exit 0 đã in, 2 tham số sai, 3 không đọc được, 4 chưa có lô.

`verify` chạy trong một giao dịch `REPEATABLE READ READ ONLY`. Lệnh này **không** ghi audit, khác `release eligibility`, để chạy được bằng role chỉ đọc và trên bản restore.

| Exit | Nghĩa |
|---|---|
| 0 | Mọi lô khớp. Luôn in số dòng chưa niêm phong. Không có `--anchor` thì in rõ `anchor=none: không chứng minh được trước chủ DB` |
| 1 | Phát hiện sai lệch, in mã và số lô |
| 2 | Tham số sai |
| 3 | Không kiểm được: chưa có lô, `canon_version` lạ, file neo hỏng, lỗi DB |

Quy ước 0/1/2/3 giống `release eligibility` (`packages/db/src/admin-cli.ts:268-292`). Hiện lỗi DB chưa bắt trong CLI trả 1 (`admin-cli.ts:803`), nên lệnh mới phải tự bắt và trả 3 để không lẫn với "phát hiện sai lệch".

| Mã | Phát hiện |
|---|---|
| `ROWS_MISMATCH` | Dòng trong lô bị sửa hoặc đổi chỗ nội dung |
| `ROW_MISSING` | Số dòng ít hơn `row_count` |
| `ROW_UNCOVERED` | Có dòng `id` ≤ F không thuộc lô nào (chèn giữa) |
| `CHAIN_BROKEN` | `seq` thiếu, `prev_digest` hoặc `seal_digest` sai, hai lô phủ cùng `id` |
| `ANCHOR_MISMATCH` / `ANCHOR_AHEAD` | Digest khác neo / neo có lô mà DB không còn (cắt đuôi, hoặc restore) |
| `SEAL_LAG` | Dòng chưa niêm phong cũ hơn ngưỡng, chỉ khi có `--max-lag-minutes` |
| `BACKDATED` (cảnh báo, exit 0) | `occurred_at` cũ hơn dòng mới nhất của lô trước quá 1 giờ. Có thể hợp lệ vì `now()` là lúc bắt đầu giao dịch |

Mã `AUDIT_MISSING` (dòng ở ba bảng khoá UUID không có sự kiện audit tương ứng) **chưa làm**: có một đường ghi `release_approvals` không tạo audit, được sửa ở PR #518.

### 4.5 Restore, dữ liệu cũ, thời hạn lưu, cờ

- **Restore:** dump chứa cả `audit_events` và `audit_seals` từ cùng snapshot, nên `verify` không kèm neo phải đạt. Lô và dòng sau thời điểm backup đã mất, nên neo mới hơn sẽ báo `ANCHOR_AHEAD`. Người vận hành ghi biên bản restore với lô cuối còn lại rồi chạy `--restored-after-seq N`: neo cũ có `seq > N` được liệt kê là `superseded`, không bị bỏ qua im lặng.
- **Cluster mới:** transaction ID bắt đầu lại, không so được với lô cũ. Mục 4.3 vẫn không báo nhầm: ID mới nhỏ hơn thì `F` chỉ tăng muộn; lớn hơn thì các giao dịch dở của cluster cũ cũng không còn. Phải có test cho cả hai chiều.
- **Dữ liệu cũ:** lần chạy đầu niêm phong toàn bộ dòng đang có. Điều đó chỉ chứng minh dữ liệu không đổi **từ lúc niêm phong**, không chứng minh trước đó nguyên vẹn.
- **Thời hạn lưu:** hiện không có job xoá `audit_events`; đề xuất giữ nguyên. Nếu sau này phải xoá, xoá trọn lô, giữ dòng `audit_seals` và thêm bản ghi xoá riêng để `verify` phân biệt.
- **Cờ:** `AUDIT_SEAL_ENABLED=false` mặc định, chỉ bật khi đúng `"true"`, theo mẫu `WORKER_INSTANCE_RETENTION_ENABLED` (`apps/api/src/worker-config.ts:114`). Tắt cờ thì ghi audit không đổi. Job lỗi thì ghi log, không ảnh hưởng nghiệp vụ.

### 4.6 Niêm phong thêm ba bảng (Q6 = B, D-2026-12-31-12)

`release_approvals`, `release_manifests` và `hotfix_events` dùng khoá UUID, không có số thứ tự tăng dần. Thuật toán sàn `F` ở mục 4.3 không áp dụng được, nên các bảng này được niêm phong theo danh sách khoá:

- **Một chuỗi chung.** `audit_seals` có thêm `source` (tên bảng, CHECK theo danh sách cố định) và `row_ids uuid[]`. Mỗi lô chỉ thuộc một nguồn: `audit_events` dùng `covered`, ba bảng kia dùng `row_ids`; CHECK bắt buộc đúng một trong hai. `covered`, `max_id` vì vậy cho phép NULL. `source` và `row_ids` nằm trong `seal_digest`.
- **Chọn dòng:** mọi dòng nhìn thấy trong snapshot mà `id` chưa thuộc lô nào của nguồn đó, sắp theo `id`. Dòng commit muộn tự vào lô sau, không cần tính lỗ.
- **Tuần tự hoá:** cùng quy tắc mục 4.2, mỗi nguồn một thẻ phiên bản và danh sách cột cố định. Lô bị giới hạn theo cả số dòng lẫn số byte, vì `canonical_json` có thể tới 256 KiB.
- **Phát hiện được:** sửa dòng (`ROWS_MISMATCH`), xoá dòng (`ROW_MISSING`).
- **Không phát hiện được bằng niêm phong:** dòng giả được **chèn thêm** sẽ được niêm phong như dòng thật, vì UUID không cho biết dòng nào đến trước. Bước bù: `verify` đối chiếu dòng ở ba bảng này với sự kiện audit tương ứng và báo `AUDIT_MISSING` (cảnh báo) khi không có. Phải kiểm mọi đường ghi hiện có đều tạo audit trước khi dùng mã này.
- `hotfixes` (bảng trạng thái, được phép cập nhật) không niêm phong; lịch sử của nó nằm ở `hotfix_events`.

## 5. Tách role DB (C, task riêng)

- `aidevteam_owner`: sở hữu bảng, chỉ dùng khi migrate. `aidevteam_app`: chỉ có `SELECT, INSERT` trên `audit_events`, `audit_seals`, `release_approvals`, `release_manifests`, `hotfix_events`; quyền tối thiểu trên bảng khác.
- Role không phải chủ bảng bị từ chối UPDATE, DELETE, TRUNCATE, tắt hoặc xoá trigger, đổi `session_replication_role` và thay hàm `forbid_mutation()` (E7).
- **Việc phát sinh:** một mật khẩu DB mới do Owner tạo; `release.sh` cần file môi trường riêng cho migrate; quyền mặc định cho bảng tạo sau này; tạo role là thao tác của người vận hành, không nằm trong migration.
- **Bẫy khi restore:** `deploy/restore.sh` dùng `--no-owner --no-privileges`, nên GRANT không quay lại. Phải có script cấp quyền lại, kèm test.
- C không chống được superuser hay root VPS. Neo ngoài vẫn cần.

## 6. Kế hoạch test

Tích hợp trên PostgreSQL 16, dữ liệu giả. Test âm giả lập chủ DB bằng cách tắt trigger.

| Nhóm | Ca | Kỳ vọng |
|---|---|---|
| Âm | Sửa lần lượt **từng** cột, gồm 1 micro giây của `occurred_at` | 1, `ROWS_MISMATCH` |
| Âm | Xoá dòng ở đầu, giữa, cuối lô | 1, `ROW_MISSING` |
| Âm | Chèn vào lỗ dưới `F` | 1, `ROW_UNCOVERED`; job không niêm phong dòng đó |
| Âm | Đổi chỗ nội dung hai dòng; đổi thứ tự hoặc xoá một lô | 1, `ROWS_MISMATCH` / `CHAIN_BROKEN` |
| Âm | Cắt đuôi cả dòng lẫn lô | Không neo: 0 (**ghi rõ giới hạn**). Có neo: 1, `ANCHOR_AHEAD` |
| Âm | Sửa dòng rồi tính lại toàn chuỗi | Không neo: 0 (**ghi rõ giới hạn**). Có neo: 1, `ANCHOR_MISMATCH` |
| Đồng thời | `id` nhỏ commit sau; rollback; giao dịch mở qua nhiều lô; prepared transaction; hàng tồn > 1.000 dòng | Mọi dòng đã commit thuộc đúng một lô, không báo nhầm |
| Đồng thời | Dừng giữa `nextval` và INSERT, qua một chu kỳ | Dòng được niêm phong |
| Đồng thời | Hai job chạy cùng lúc; job chết giữa chừng | Một chuỗi duy nhất, chạy lại được |
| Chuẩn hoá | Vector mục 4.2; unicode; `null` và chuỗi rỗng; số lớn; `TimeZone` khác; `infinity` | Digest ổn định; `infinity` → lỗi |
| Vận hành | `pg_dump` → restore → verify → niêm phong tiếp; cluster có transaction ID nhỏ hơn và lớn hơn | 0, không báo nhầm |
| Vận hành | Migration up/down; cờ tắt; verify không ghi gì; đủ exit 0/1/2/3 | Đạt |
| Hiệu năng | Đường ghi khi job chạy; thời gian verify với 1 triệu dòng | Ghi số đo, chưa đặt ngưỡng |

## 7. Triển khai theo task nhỏ

Mã task là đề xuất. Các PR chạm migration, deploy hoặc bảo mật chờ Owner duyệt.

| Task | Nội dung | Phụ thuộc |
|---|---|---|
| P1-08C | Hàm chuẩn hoá, digest, vector test. Chưa nối DB | Duyệt mục 9 |
| P1-08D | Migration `audit_seals`, job niêm phong, cờ tắt | P1-08C |
| P1-08E | `admin audit seal verify`, toàn bộ test âm | P1-08D |
| P1-08F | Xuất neo: file cạnh backup, script kéo về (tên file riêng, không bị `Keep = 14` xoá), dòng neo trong báo cáo release, runbook | P1-08E; N1 cần R-33 được cài |
| Bật cờ | Dự án không có staging (D-2026-12-02-03): thử trên DB dev và bản restore từ backup trước, rồi bật trên production qua release thường lệ và theo dõi `verify` 7 ngày | P1-08F |
| P1-08G | Tách role DB, sửa `release.sh`, script cấp quyền sau restore | Q3 |

Lùi lại: tắt cờ. Không cần `migrate down`.

## 8. Bằng chứng

Thử ngày 31/12/2026 trên PostgreSQL 16.16 cục bộ, trong DB tạm `p108b_design_test` có đủ 64 migration; DB đã xoá sau khi thử.

| Mã | Kết quả quan sát |
|---|---|
| E1 | `id` 1 còn mở, `id` 2 đã commit: chỉ thấy 2. `xmin` của snapshot bằng ID giao dịch đang mở |
| E2 | `id` của giao dịch rollback thành lỗ |
| E3 | Sau `nextval`, `pg_current_xact_id_if_assigned()` vẫn NULL |
| E5 | `to_char` cho cùng kết quả ở hai `TimeZone`/`DateStyle`, còn `::text` thì khác. `jsonb::text` parse lại không đổi. `infinity` cho NULL |
| E6 | Trigger chặn UPDATE. Chèn với `OVERRIDING SYSTEM VALUE` và ngày năm 2020 thành công |
| E7 | Role chỉ có SELECT/INSERT: mọi thao tác sửa, xoá, đổi trigger/hàm bị từ chối |
| E8 | Chủ bảng **không phải superuser** tắt trigger, UPDATE, bật lại: thành công |
| E9 | `LOCK ... IN SHARE MODE` bị chặn khi có một giao dịch ghi đang mở |
| E11 | Bản nháp thuật toán 4.3: dòng commit muộn vào lô sau; chèn vào lỗ chết không được niêm phong và bị liệt kê là chưa phủ |
| E12 | Khoảng 0,9 giây so với 4,7 giây. Chỉ là phép thử nhỏ trên máy dev, không phải benchmark |

**`UNVERIFIED`:**

- Role DB và quyền thật trên production.
- Vòng `pg_dump`/restore đầy đủ với `audit_seals`; hành vi khi sang cluster có transaction ID khác (mới chỉ lập luận).
- `jsonb::text` giống nhau giữa các major version PostgreSQL.
- Prepared transaction, hai job đồng thời, ca dừng giữa `nextval` và INSERT.
- Hiệu năng verify trên dữ liệu lớn; số dòng audit hiện có trên production.
- Trạng thái cài đặt backup ngoài VPS (R-33 đang ghi là mở).

## 9. Owner cần quyết định

**Q1. Cơ chế phát hiện?**
A. Chuỗi từng dòng. B. Niêm phong theo lô. C. Không làm, chấp nhận rủi ro T-14.
→ **Đề xuất B.**

**Q2. Neo ở đâu?**
A. Chỉ báo cáo release. B. Báo cáo release và file kéo về cùng backup hằng ngày. C. Thêm dịch vụ ngoài, cần secret mới.
→ **Đề xuất B.** Nếu R-33 chưa cài xong thì chạy A trước.

**Q3. Khi nào tách role DB (R-16)?**
A. Trước B. B. Ngay sau khi B và neo chạy ổn. C. Không làm.
→ **Đề xuất B.** Tách role chạm đường deploy và cần mật khẩu mới; nếu ưu tiên ngăn chặn hơn phát hiện thì chọn A.

**Q4. Chu kỳ niêm phong và neo?**
A. 5 phút và hằng ngày. B. 5 phút và hằng giờ (máy ngoài phải bật liên tục). C. 1 giờ và hằng ngày.
→ **Đề xuất A.** Chấp nhận cửa sổ tối đa khoảng 24 giờ đối với người sở hữu DB, dài hơn nếu máy kéo backup tắt.

**Q5. Thời hạn lưu `audit_events`?**
A. Không xoá, xem lại khi dung lượng thành vấn đề. B. Đặt thời hạn ngay.
→ **Đề xuất A.**

**Q6. Phạm vi bảng?**
A. Chỉ `audit_events`. B. Niêm phong trực tiếp cả `release_approvals`, `release_manifests`, `hotfix_events`.
→ **Đề xuất A.** Các bảng đó đã có audit kèm theo, và biên nhận còn đối chiếu được với comment trên GitHub. Hạn chế: sửa trực tiếp các bảng đó chỉ lộ khi đối chiếu với audit.

**Q7. Khi `verify` báo sai lệch thì sao?**
A. Chỉ báo, người điều tra. B. Chặn deploy.
→ **Đề xuất A** cho tới khi có ít nhất 30 ngày không báo nhầm.
