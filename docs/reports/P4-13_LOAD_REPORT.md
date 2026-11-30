# Báo Cáo Kiểm Thử Tải, Tranh Chấp Và Phục Hồi Lỗi Nhiều Worker (P4-13)

> **Cảnh báo:** Toàn bộ số đo hiệu năng, throughput và độ trễ trong báo cáo này được thực hiện **cục bộ trên máy dev (Windows / PostgreSQL Docker)**, nhằm mục đích xác minh tính đúng đắn về mặt tranh chấp và tính toàn vẹn dữ liệu, **không đại diện cho năng lực tải production**.

---

## 1. Môi Trường Thực Tế

Thông tin thu thập trực tiếp từ hệ điều hành và cơ sở dữ liệu kiểm thử:

- **Hệ điều hành:** Windows 10 Pro (x64), OS Build `10.0.19045` (`win32` / `Windows_NT`)
- **Node.js runtime:** `v24.22.3`
- **PostgreSQL version:** `PostgreSQL 16.16 (Debian 16.16-1.pgdg12+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14+deb12u1) 12.2.0, 64-bit`
- **Cấu hình tải mặc định:**
  - Số worker instance độc lập: `4` (mỗi instance có `pg.Pool` riêng, `maxConcurrency = 4`)
  - Tổng số job / run: `200`
  - Biến môi trường tuỳ chỉnh: `P4_13_INSTANCES`, `P4_13_RUNS`

---

## 2. Kết Quả Kiểm Thử Từng Kịch Bản (A-1..A-5, B-1..B-5)

| Mã | Kịch Bản | Kết Quả | Chi Tiết & Số Đo Thực Nghiệm |
|---|---|---|---|
| **A-1** | Claim run: không claim trùng (4 instance, 200 runs) | **PASS** | 200/200 run được claim đúng 1 lần (0 trùng ID). 100% kết thúc ở `SUCCEEDED`. Đúng 200 audit `run.finished` (0 trùng `target_id`). Không còn run `QUEUED`/`RUNNING`. |
| **A-2** | Concurrency: tôn trọng giới hạn `max_concurrency` | **PASS** | Theo dõi in-flight client-side và truy vấn DB xác nhận không instance nào vượt quá 4 job chạy cùng lúc. Kịch bản chuyên biệt với limit=2 từ chối chính xác mọi claim vượt hạn. |
| **A-3** | Instance chết giữa chừng & parallel `reapExpiredRuns` | **PASS** | Worker X chết giữ 6 run; 3 instance sống gọi `reapExpiredRuns` song song: mỗi run bị reap đúng 1 lần (6 audit `run.finished` reason `lease_expired`). Đúng 6 retry được tạo (`retry_of`), 6 audit `run.retry_scheduled`. Toàn bộ retry hoàn tất `SUCCEEDED`. |
| **A-4** | Complete muộn từ zombie instance (đã mất lease) | **PASS** | 6 lời gọi `complete()` muộn từ X với token cũ đều trả về `{ applied: false }`. Trạng thái run giữ nguyên `INTERRUPTED`. Không ghi nhận thêm audit `run.finished` thừa. |
| **A-5** | `stopInstance` khi đang có tải | **PASS** | Dừng instance 1 giữa lúc có tải; instance 1 không thể claim thêm bất kỳ run nào (trả về `null`). 2 instance còn lại hoàn tất trọn vẹn 30/30 runs. |
| **B-1** | Worktree lease: cùng path (20 calls song song) | **PASS** | 20 lời gọi `acquireLease` song song trên cùng một worktree path: đúng 1 thành công (fulfilled), 19 bị từ chối với lỗi `{ code: "worktree_in_use" }`. DB chỉ ghi nhận 1 active lease. |
| **B-2** | Worktree lease: cùng `(repo_key, branch)` (20 calls song song) | **PASS** | 20 lời gọi song song cùng repo_key và branch khác path: đúng 1 thành công, 19 bị từ chối với `{ code: "worktree_in_use" }`. |
| **B-3** | Worktree lease: chuẩn hoá path (cross-platform & case-insensitive) | **PASS** | Logic `normalizeLeasePath` chuẩn hoá đồng nhất trên cả win32 và linux. Thử nghiệm concurrent với các biến thể (hoa/thường trên win32, dấu `/`, `\`, `.`) chỉ cho phép đúng 1 lease được cấp. |
| **B-4** | Worktree lease: vòng lặp tranh chấp release & re-acquire (50 vòng) | **PASS** | 50 vòng lặp, mỗi vòng 4 client tranh nhau acquire → người thắng giải phóng (`releaseLease`) → vòng kế tiếp. Mỗi vòng đúng 1 người thắng. Kết thúc không còn lease active. |
| **B-5** | `listStaleLeases` / `cleanupStale` chạy song song từ 2 client | **FAIL (BUG)** | **Phát hiện lỗi thật `BUG-P4-13-1`**: `cleanupStale` thiếu kiểm soát tranh chấp, dẫn tới việc đếm trùng (`cleaned = 10` trên 5 lease). Test được giữ ở trạng thái `it.fails` theo giao thức. |

---

## 3. Số Đo Hiệu Năng Cục Bộ (Benchmark A-1)

Dưới cấu hình mặc định (4 instance độc lập, mỗi instance 4 slot đồng thời = 16 slot song song, 200 runs trên PostgreSQL local):

- **Tổng thời gian xử lý 200 runs:** `1,552.3 ms` (~1.55 giây)
- **Throughput:** `128.84 runs/giây`
- **Độ trễ một lần `claim` (đo phía client):**
  - **p50:** `77.94 ms`
  - **p95:** `175.40 ms`

---

## 4. Lỗi Phát Hiện: `BUG-P4-13-1`

### Mô tả lỗi
- **Thành phần:** `packages/worker-runtime/src/leases.ts` (các hàm `listStaleLeases` và `cleanupStale`).
- **Hiện tượng:** Khi 2 tiến trình worker đồng thời kích hoạt `cleanupStale` trên cùng tập các lease đã cũ (stale leases):
  1. `listStaleLeases` thực hiện câu lệnh `SELECT` thông thường, không có khoá hàng (`FOR UPDATE SKIP LOCKED`). Do đó cả hai client đều đọc được toàn bộ danh sách lease giống nhau (ví dụ: 5 lease).
  2. Mỗi client duyệt danh sách, gọi `manager.remove()` và `releaseLease(pool, lease.id)`.
  3. Client thứ nhất gọi `releaseLease` thành công (`UPDATE` ảnh hưởng 1 dòng, trả về `true`).
  4. Client thứ hai gọi `releaseLease` sau, câu lệnh `UPDATE` không tìm thấy dòng nào có `released_at IS NULL` nên trả về `false`.
  5. Tuy nhiên, hàm `cleanupStale` **không kiểm tra giá trị trả về của `releaseLease`** mà thực hiện tăng biến đếm `report.cleaned++` vô điều kiện:
     ```ts
     await manager.remove({ ... });
     await releaseLease(pool, lease.id);
     report.cleaned++; // BUG: Tăng cả khi releaseLease trả về false!
     ```
  6. Kết quả: cả hai client đều báo cáo đã dọn sạch 5 lease, tổng số lease được dọn là `5 + 5 = 10 > 5`, vi phạm nguyên tắc "mỗi lease chỉ được dọn đúng một lần".
- **Trạng thái xử lý theo giao thức:** Không sửa `src/` trong task này. Test tái hiện được giữ ở trạng thái `it.fails(...)` kèm comment `BUG-P4-13-1` trong `packages/worker-runtime/test/integration/lease-contention.test.ts`.

---

## 5. Kiểm Tra Ngược (Mutation Verification)

Đã tiến hành gỡ bỏ tạm thời các chốt bảo mật để xác nhận test phản ánh đúng rủi ro (sau khi kiểm tra đều khôi phục nguyên vẹn trạng thái git sạch):

1. **Mutation 1 (Bỏ `FOR UPDATE SKIP LOCKED` trong `claim` của `apps/api`):**
   - *Thao tác:* Xoá mệnh đề `FOR UPDATE OF r SKIP LOCKED` trong hàm `claim` của `apps/api/src/runs/run-queue.service.ts`.
   - *Kết quả:* Test `A-2` thất bại ngay lập tức (`AssertionError: expected null not to be null`), exit code = 1. Khi hai instance claim đồng thời, cả hai cùng chọn một hàng, dẫn đến một instance claim thành công còn instance kia nhận `null`.
   - *Khôi phục:* `git checkout -- apps/api/src/runs/run-queue.service.ts`.

2. **Mutation 2 (Bỏ unique index `worktree_leases_active_path_unique` trong DB test):**
   - *Thao tác:* Vô hiệu hoá index `worktree_leases_active_path_unique` trong migration `0019_worktree_leases.up.sql`.
   - *Kết quả:* Test `B-1` thất bại ngay lập tức (`AssertionError: expected [ Array(20) ] to have a length of 1 but got 20`), exit code = 1. Toàn bộ 20 lời gọi song song cùng path đều thành công thay vì chỉ 1.
   - *Khôi phục:* `git checkout -- packages/db/migrations/0019_worktree_leases.up.sql`.

---

## 6. Kiểm Tra Tính Ổn Định (Stability - AC-4)

Cả hai bộ test integration mới không phụ thuộc thứ tự và không dùng `sleep` cố định quá 1 giây (chỉ yield event loop qua `setImmediate` hoặc backoff 10ms khi rỗng hàng đợi). Chạy 3 lần liên tiếp độc lập:

- **Lần 1:**
  - `multi-worker-contention.test.ts`: **PASS** (4/4 tests, 11.64s)
  - `lease-contention.test.ts`: **PASS** (5 tests pass, 1 expected fail, 12.26s)
- **Lần 2:**
  - `multi-worker-contention.test.ts`: **PASS** (4/4 tests, 9.52s)
  - `lease-contention.test.ts`: **PASS** (5 tests pass, 1 expected fail, 6.85s)
- **Lần 3:**
  - `multi-worker-contention.test.ts`: **PASS** (4/4 tests, 6.78s)
  - `lease-contention.test.ts`: **PASS** (5 tests pass, 1 expected fail, 6.72s)

---

## 7. Hướng Dẫn Chạy Lại Kiểm Thử

Để chạy lại với tải mặc định:
```powershell
$env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_test"
pnpm --filter @aidevteam/api exec vitest run test/integration/multi-worker-contention.test.ts
pnpm --filter @aidevteam/worker-runtime exec vitest run test/integration/lease-contention.test.ts
```

Để chạy với biến tuỳ chỉnh tải (ví dụ: 6 instance, 300 runs):
```powershell
$env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_test"
$env:P4_13_INSTANCES = "6"
$env:P4_13_RUNS = "300"
pnpm --filter @aidevteam/api exec vitest run test/integration/multi-worker-contention.test.ts
```

Chạy toàn bộ integration test của repo:
```powershell
$env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_test"
pnpm test:integration
```

---

## 8. Owner Cần Kiểm Tra

1. **Khắc phục lỗi `BUG-P4-13-1` trong `packages/worker-runtime/src/leases.ts`:**
   - Trong `cleanupStale`: Chỉ tăng `report.cleaned++` và ghi chi tiết thành công nếu `await releaseLease(pool, lease.id)` trả về `true`. Nếu trả về `false` (lease đã được dọn bởi tiến trình khác), bỏ qua hoặc không tính vào `cleaned`.
   - Hoặc/Đồng thời: Bổ sung cơ chế `FOR UPDATE SKIP LOCKED` trong hàm truy vấn `listStaleLeases` khi chạy trong giao dịch dọn dẹp để ngăn hai tiến trình nhận cùng một tập lease cần xoá.
2. **Theo dõi giới hạn connection pool:** Khi triển khai nhiều worker tiến trình trên production, cần đảm bảo tổng số kết nối giữa các `pg.Pool` không vượt quá `max_connections` của PostgreSQL cluster (mỗi worker nên giới hạn `max: 5` đến `10`).
