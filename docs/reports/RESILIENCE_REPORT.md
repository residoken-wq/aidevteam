# Báo Cáo Kiểm Thử Khả Năng Chịu Lỗi (P10-03)

> **Cảnh báo:** Toàn bộ kiểm thử được thực hiện **cục bộ trên máy dev Windows** bằng tiến trình thật (`node apps/api/dist/main.js`, `node apps/api/dist/worker-main.js`, `node packages/db/dist/admin-cli.js`) kết nối tới cơ sở dữ liệu PostgreSQL thử nghiệm riêng (`resilience_p10_03_test` tại `127.0.0.1:55432`) với dữ liệu giả hoàn toàn. **Không** chạy trên VPS hay production.

---

## 1. Môi Trường Thực Tế & Lệnh Chạy

- **Hệ điều hành:** Windows (`win32`)
- **Node.js / pnpm:** `v24.22.3` / `10.34.9`
- **PostgreSQL server (`127.0.0.1:55432`):** `PostgreSQL 16.16`
- **Cơ sở dữ liệu test riêng:** `resilience_p10_03_test` (tạo mới từ migrations + seed giả, dọn sạch khi kết thúc)
- **Script chạy một lệnh:**
  ```bash
  pnpm build:packages
  pnpm --filter @aidevteam/api build
  node tests/resilience/run-resilience.mjs
  ```
- **Tài liệu hướng dẫn:** [tests/resilience/README.md](../../tests/resilience/README.md) · **Mã nguồn test:** [tests/resilience/run-resilience.mjs](../../tests/resilience/run-resilience.mjs)

---

## 2. Kết Quả 8 Kịch Bản Bắt Buộc

Lần chạy đầy đủ ngày `2026-12-08` (lệnh `node tests/resilience/run-resilience.mjs`, `exit_code = 0`, tổng thời gian ~2m19s):

| # | Kịch bản | Kết quả | Thời gian | Bằng chứng đo được (số đếm, trạng thái, lệnh) |
|---|---|---|---:|---|
| **1** | **API chết (`SIGKILL`) giữa lúc run đang `RUNNING` → khởi động lại** | **PASS** | `10,227 ms` | Dispatch qua `POST /projects/example-project/tasks/:n/dispatch` (`201`) → claim unleased (`RUNNING`) → `SIGKILL` tiến trình `main.js` (`pid=3400`) → khởi động lại `main.js` (`MOCK_WORKER_ENABLED=true`): `onApplicationBootstrap` gọi `recoverUnleasedRuns()` chuyển `run1` sang `INTERRUPTED` (`error_code='interrupted'`), tạo đúng 1 retry (`QUEUED`, `attempt=2`, `retry_of=run1.id`, `retry_count=1`), `stuck_running=0`. |
| **2** | **Hai instance API dùng chung DB dispatch cùng task đồng thời** | **PASS** | `6,489 ms` | Hai tiến trình `main.js` độc lập trên cổng `3931` và `3932`: **(a)** Không có `Idempotency-Key`, cùng worker: 1 trả `201`, 1 trả `409 worker_busy`, `COUNT(*) FROM agent_runs = 1`. **(b)** Có `Idempotency-Key` gửi 10 request song song qua cả 2 cổng: cả 10 trả về cùng 1 `run.id`, `COUNT(*) FROM agent_runs = 1`, `COUNT(*) FROM audit_events (run.dispatched) = 1`. |
| **3** | **Retry qua restart + circuit breaker / dead letter** | **PASS** | `44,276 ms` | **(a)** Run 1 fail với `errorCode='timeout'` → tạo retry 1 (`QUEUED`, `attempt=2`, `retry_count=1`, `available_at - queued_at = 30,000 ms`). `SIGKILL` `main.js` trước hạn retry → khởi động lại `main.js` (`MOCK_WORKER_ENABLED=true`): kiểm tra ngay sau restart retry vẫn `QUEUED` (không chạy sớm); sau 30s backoff retry chạy đúng 1 lần tới `SUCCEEDED`, `COUNT(*) WHERE retry_of = run1.id = 1`. **(b)** 5 lỗi `timeout` liên tiếp trong 10 phút kích hoạt `dead_letter_reason='circuit_open'`; sau `SIGKILL` + restart `main.js`, `dead_lettered_at` và `circuit_open` giữ nguyên, `0` retry sinh thêm. |
| **4** | **Huỷ run trùng lúc run kết thúc (CLAUDE.md §6.2-5)** | **PASS** | `12,536 ms` | Qua 20 vòng đua đồng thời (`POST /runs/:id/cancel` tới `main.js` vs `RunQueue.complete()` đặt `SUCCEEDED`, gồm 10 vòng đồng thời 0ms và 10 vòng trễ 10–30ms): `cancel_won=10`, `complete_won=10`, loại trừ lẫn nhau `20/20` (không có lần nào `SUCCEEDED` ghi đè `CANCELLED` hoặc ngược lại), mỗi run có đúng `1` audit (`run.cancelled` hoặc `run.finished`, `single_audit=20/20`). |
| **5** | **Release train / hotfix đồng thời (CLI)** | **PASS** | `9,113 ms` | **(a)** 4 tiến trình `node packages/db/dist/admin-cli.js release train open` chạy song song cùng project/ngày: cả 4 `exit 0`, đúng `1` lệnh in `opened`, `3` lệnh in `exists`, `COUNT(*) FROM release_trains = 1`. **(b)** 2 tiến trình `release hotfix advance ... HOTFIX_BRANCH` chạy song song: 1 `exit 0` (`advanced`), 1 `exit 1` (`refused`), `hotfixes.state = 'HOTFIX_BRANCH'`, `hotfix_events = 2`. **(c)** Cạnh tranh `HOTFIX_BRANCH` vs `TARGETED_TESTS` đồng thời: tuần tự chuẩn `NULL->INCIDENT_CONFIRMED->HOTFIX_BRANCH->TARGETED_TESTS`, không nhảy cóc trạng thái. |
| **6** | **Webhook GitHub giao lặp / đồng thời** | **PASS** | `3,830 ms` | Gửi 10 request `POST /webhooks/github` đồng thời + 1 replay tuần tự với cùng `X-GitHub-Delivery` và HMAC hợp lệ (secret giả dựng lúc chạy): đúng `1` trả `202 accepted`, `10` trả `200 duplicate`, `COUNT(*) FROM github_webhook_deliveries = 1`. Gửi thêm cùng body với `X-GitHub-Delivery` khác: trả `200 duplicate`, ghi 1 audit `github.webhook_replay_suspected`, tổng số dòng DB vẫn là `1`. |
| **7** | **Mất kết nối DB tạm thời & bão hoà pool** | **PASS** | `14,353 ms` | **(a)** Dưới tải đọc đồng thời (`6` worker gọi `GET /projects`), chạy `pg_terminate_backend` ngắt `17` kết nối chỉ của DB `resilience_p10_03_test` (3 đợt): `main.js` **không crash** (`exitCode === null`), `ok=26`, `controlled_5xx=9` (không lộ `postgres://`, host, port hay stack trace). **(b)** Giữ `pg_advisory_xact_lock` làm bão hoà `pg.Pool` (`max=10`, `connectionTimeoutMillis=5000`) và gửi 12 request `POST .../dispatch`: `/health/ready` trả `503 unavailable`, các request quá hạn nhận `2` phản hồi `503` kèm `Retry-After: 5` (`message: "service_unavailable"`). Khi nhả lock, `/health/ready` tự hồi phục `200 ok`. |
| **8** | **Khởi động lại `worker-runtime` khi có tiến trình con đang chạy** | **PARTIAL (`NOT RUN` phần PGID con)** | `9,966 ms` | **Phần đã chạy (`PASS`):** `SIGKILL` tiến trình thật `node apps/api/dist/worker-main.js`, đợi quá `WORKER_LEASE_MS=800`, khởi động lại `worker-main.js` → reaper tự chuyển run từ `RUNNING` sang `INTERRUPTED` (`error_code='lease_expired'`), và `cleanupStale` thu hồi `worktree_leases` (`cleaned=1, failed=0`) + xoá thư mục stale.<br>**Phần `NOT RUN`:** Dọn tiến trình con worker / process group (`-pgid`) không mồ côi khi restart `worker-runtime`. **Lý do:** Theo quyết định `D-2026-11-30-14` (`AGY_REAL_EXECUTION_ALLOWED = false`, `gate.test.ts` cấm `child_process`/`spawn` trong `src/agy/`, `apps/api/src` cấm `child_process`), Release 0.1 chưa spawn tiến trình con worker dài hạn ngoài `safeGit`; đồng thời máy kiểm thử là Windows (`win32`) không dùng POSIX process group như Linux container. |

---

## 3. Kiểm Tra Ngược (AC-4 Mutation Checks)

Mỗi chốt bảo vệ được tạm thời gỡ khỏi mã nguồn, build lại `@aidevteam/api`, chạy kịch bản tương ứng để chứng minh test **bắt được lỗi (`exit_code = 1`)**, rồi khôi phục bằng `git checkout -- <file>`:

| # | Chốt chống trùng / khôi phục tạm gỡ | Kịch bản chạy | Kết quả thật |
|---|---|---|---|
| **M1** | Gỡ `AND r.status = 'RUNNING'` trong `RunQueue.complete()` (`apps/api/src/runs/run-queue.service.ts`) | `node tests/resilience/run-resilience.mjs --only 4` | **FAIL (`exit_code = 1`)** — `agent run transition CANCELLED -> SUCCEEDED is not allowed` |
| **M2** | Gỡ kiểm tra `worker_busy` trong `RunDispatchService.dispatchInTransaction()` (`apps/api/src/runs/run-dispatch.service.ts`) | `node tests/resilience/run-resilience.mjs --only 2` | **FAIL (`exit_code = 1`)** — `expected [201, 409], got [201, 201]` (tạo 2 run trùng thay vì 1) |
| **M3** | Gỡ `ON CONFLICT DO NOTHING` trong `WebhookService.receive()` (`apps/api/src/github/webhook.service.ts`) | `node tests/resilience/run-resilience.mjs --only 6` | **FAIL (`exit_code = 1`)** — `expected 10 duplicate (200), got 0` |

---

## 4. Phát Hiện, Giới Hạn & Đề Xuất

### 4.1. Khoảng trống / hành vi ghi nhận được
1. **Dispatch cùng task trên 2 worker khác nhau khi không truyền `Idempotency-Key` (Đã quyết định theo `D-2026-12-21-04` và triển khai ở `P10-03B`):** Trước đây `RunDispatchService.dispatchInTransaction()` dùng `pg_advisory_xact_lock` theo org và kiểm tra `worker_busy` (mỗi worker chỉ có tối đa 1 run `QUEUED`/`RUNNING`), nhưng chưa chặn việc 2 yêu cầu không có `Idempotency-Key` cùng lúc dispatch **cùng một task** lên **2 worker khác nhau**. Theo quyết định `D-2026-12-21-04`, mỗi task chỉ được có tối đa 1 run ở trạng thái `QUEUED` hoặc `RUNNING`; ràng buộc này đã được áp dụng ở tầng DB (`0050_agent_runs_one_active_per_task`, partial unique index `agent_runs_one_active_per_task_uniq`) và API (`409 task_run_active`).
2. **Dọn tiến trình con mồ côi khi restart `worker-runtime`:** Chưa có đường chạy thật cho worker subprocess ngoài `safeGit` (`AGY_REAL_EXECUTION_ALLOWED = false`). Khi kích hoạt runner thật sau này, cần test trực tiếp cơ chế kill process group (`-pgid` trên Linux) và thu hồi PID sau `SIGKILL` trên môi trường Linux/Docker.

### 4.2. Giới hạn môi trường
- Toàn bộ phép đo chạy trên **Windows 10 (`win32`)** với PostgreSQL `16.16` trên localhost (`127.0.0.1:55432`), không phải môi trường Docker Compose / VPS Linux production (`SIGTERM` trên Windows kết thúc tiến trình khác với tín hiệu POSIX + PGID trên Linux).
- Kịch bản 7 tạo mất kết nối qua `pg_terminate_backend` và giữ `pg_advisory_xact_lock`, không kiểm chứng ngắt mạng TCP cấp firewall/iptables hay restart dịch vụ PostgreSQL thật trên VPS.

### 4.3. Đề xuất
- Bổ sung bước chạy `node tests/resilience/run-resilience.mjs` (hoặc job Linux riêng cho kịch bản `SIGKILL`/PGID) trong pipeline Linux CI sau khi bật runner thật.
- Xem xét rõ ràng quy tắc sản phẩm cho việc dispatch đồng thời cùng task lên 2 worker khác nhau khi thiếu `Idempotency-Key`.

---

## 4.4. Kiểm chứng lại của Claude (QA, máy 1, 08/12/2026)

| Lần | Lệnh | Kết quả |
|---|---|---|
| 1 | `node tests/resilience/run-resilience.mjs` (ngay sau khi PostgreSQL test được khởi động lại vì sập lúc 01:32) | `exit 1`: S1–S7 PASS, **S8 FAIL** — `Timed out waiting for worker-main 1 registration after 25000ms` |
| 2, 3 | `node tests/resilience/run-resilience.mjs --only 8` | S8 PARTIAL (phần chạy được PASS) cả 2 lần |
| 4, 5 | `node tests/resilience/run-resilience.mjs` | `exit 0` cả 2 lần (136 s, 133 s): S1–S7 PASS, S8 PARTIAL |

- Lần 1 chưa tìm ra nguyên nhân (nghi do PostgreSQL vừa khôi phục sau crash, I/O cao). Không thêm retry, không nới timeout để che.
- Claude siết kiểm tra tên DB trong `RESILIENCE_DATABASE_URL` thành `^[a-z0-9_]+_test$` vì tên DB được ghép vào `DROP DATABASE`/`CREATE DATABASE`.

## 5. Owner cần kiểm tra

- [x] Xác nhận quy tắc nghiệp vụ: một `task` có được phép có nhiều hơn 1 `agent_run` ở trạng thái `QUEUED`/`RUNNING` trên **2 worker khác nhau** cùng lúc hay không — **Đã quyết định (`D-2026-12-21-04`):** mỗi task tối đa 1 run `QUEUED`/`RUNNING`; đã triển khai ở `P10-03B` (migration `0050_agent_runs_one_active_per_task` + API `409 task_run_active`).
- [ ] Ghi nhận trạng thái **`NOT RUN`** của phần **dọn tiến trình con / process group (`-pgid`) mồ côi** trong Kịch bản 8 cho tới khi bỏ gate `AGY_REAL_EXECUTION_ALLOWED` và chạy diễn tập trên Linux/VPS.
- [ ] Phê duyệt (hoặc lên lịch) chạy kiểm thử chịu lỗi bổ sung trên môi trường Linux/staging gần production khi có worker subprocess thật.
