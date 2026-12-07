# Hướng dẫn chạy Integration Test cục bộ an toàn

Tài liệu này bổ sung cho [`DEV_ENVIRONMENT.md`](./DEV_ENVIRONMENT.md) với các quy tắc chạy kiểm thử tích hợp (`@aidevteam/db` và `@aidevteam/api`) trên máy Windows / WSL2 khi dùng PostgreSQL cục bộ.

---

## 1. Quy tắc đặt tên và tách Database (bắt buộc)

Mọi suite tích hợp đều gọi `DROP SCHEMA public CASCADE` và `CREATE SCHEMA public` trước khi chạy migration (`resetSchema`).

- **Hậu tố `_test` bắt buộc:** `TEST_DATABASE_URL` phải trỏ tới database có tên kết thúc bằng `_test` (helper kiểm tra và từ chối chạy nếu không khớp để tránh xóa nhầm DB dev/staging).
- **Mỗi tiến trình / agent dùng một DB riêng:** Không bao giờ chạy hai tiến trình `test:integration` trỏ vào **cùng một tên DB**. Nếu hai agent hoặc hai terminal chạy đồng thời trên cùng một cluster PostgreSQL (ví dụ `127.0.0.1:55432`), hãy tạo DB riêng cho từng tiến trình:
  - Ví dụ tiến trình 1: `postgres://postgres@127.0.0.1:55432/aidevteam_db_1_test`
  - Ví dụ tiến trình 2: `postgres://postgres@127.0.0.1:55432/aidevteam_db_2_test`
- **Các khóa mức DB đã tách biệt theo từng DB:** `pg_advisory_lock` trong bộ runner migration (`packages/db/src/migrate.ts`) có phạm vi theo từng database trong PostgreSQL nên không khóa chéo giữa hai DB khác tên trên cùng cluster. Tuy nhiên, các tiến trình chạy song song vẫn chia sẻ I/O đĩa (`fsync` của WAL) và CPU của cùng PostgreSQL instance.

---

## 2. Lệnh chạy chuẩn

Trước khi chạy integration test, đảm bảo đã build các package workspace (`pnpm build:packages`):

```bash
# Chạy toàn bộ integration test (db + api, tuần tự từng workspace)
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_m2_test pnpm test:integration

# Chỉ chạy integration test của packages/db
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_db_test pnpm --filter @aidevteam/db test:integration

# Chỉ chạy integration test của apps/api
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_api_test pnpm --filter @aidevteam/api test:integration
```

Trên PowerShell 5.1:

```powershell
$env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_db_test"
pnpm --filter @aidevteam/db test:integration
```

---

## 3. Chạy song song và cấu hình Timeout

- **Luôn giữ `--no-file-parallelism` trong từng package:** Hai file test trong cùng package không được phép chạy song song trên cùng một `TEST_DATABASE_URL` vì `resetSchema` sẽ xóa bảng của file khác đang chạy.
- **Chạy song song giữa 2 tiến trình:** Khi chạy 2 tiến trình đồng thời trên 2 DB khác tên cùng cluster PostgreSQL WSL2, mỗi vòng `migrateUp` (~39+ migration, mỗi migration là một transaction có `fsync`) và vòng `up -> down -> up` sẽ chậm hơn khoảng `1.5x–2.5x` do chia sẻ I/O đĩa.
- **Timeout đã cấu hình sẵn:**
  - `packages/db/vitest.config.mts`: `hookTimeout: 120_000`, `testTimeout: 120_000` (các suite kiểm tra vòng `up -> down -> up` nặng cũng đặt `{ timeout: 120_000 }`).
  - `apps/api/vitest.config.mts`: `hookTimeout: 120_000`, `testTimeout: 30_000` (đủ thời gian cho `migrateUp` + `seed` + khởi tạo nhiều NestJS test app trong `beforeAll`).
- **Lưu ý thời gian chạy tổng:** Trên Windows → WSL2 PostgreSQL, chạy đầy đủ `@aidevteam/db test:integration` mất khoảng 18–25 phút (và lâu hơn khi chạy song song 2 tiến trình), vì nhiều suite migration thực hiện `resetSchema` + `migrateUp` cho từng test case. Đợi tiến trình hoàn tất theo từng file thay vì ngắt giữa chừng.

---

## 4. Nhận biết lỗi do môi trường vs lỗi code/test

- **`ECONNREFUSED 127.0.0.1:55432` hoặc socket reset giữa chừng:** Thường do PostgreSQL trong WSL2 chưa khởi động hoặc WSL gặp lỗi I/O / bị treo. Đây là **lỗi môi trường**, không phải lỗi test hay mã nguồn. Kiểm tra lại trạng thái PostgreSQL trước khi chạy lại.
- **`HookTimeoutError` / `deadlock detected` ở `DROP SCHEMA public CASCADE`:** Thường xảy ra nếu một test migration trước đó bị timeout giữa chừng khiến kết nối `pg` vẫn giữ lock và tiếp tục chạy nền trong PostgreSQL. Nếu nghi ngờ còn kết nối treo trên DB `_test`, hãy drop/recreate DB `_test` mới trước khi chạy lại.
