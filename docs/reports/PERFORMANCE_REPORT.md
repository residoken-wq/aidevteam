# Báo Cáo Kiểm Thử Tải Và Ngân Sách Hiệu Năng (P7-08)

> **Cảnh báo quan trọng:** Toàn bộ số đo trong báo cáo này được thực hiện **cục bộ trên máy dev Windows** với PostgreSQL test (`aidevteam_test`) và dữ liệu giả khối lượng lớn, **không đại diện cho năng lực chịu tải của VPS production**. Tài liệu này **không đặt SLA/SLO**; các mức ngân sách hiệu năng ở mục 6 chỉ là **đề xuất** (`REQUIRES_OWNER_APPROVAL`).

---

## 1. Môi Trường Đo

Thông số thu thập trực tiếp từ hệ thống tại thời điểm chạy benchmark (`2026-12-07T07:10:39Z` – `2026-12-07T07:33:50Z`):

- **Hệ điều hành:** Windows 10 (`win32`, `x64`, OS build `10.0.19045`)
- **CPU:** `Intel(R) Core(TM) i5-7200U CPU @ 2.50GHz` (4 logical cores)
- **RAM:** `8,089 MB` (~8 GB); bộ nhớ trống trước khi chạy là ~`928 MB` do máy đang chạy đồng thời PostgreSQL container/service, editor và tiến trình phát triển khác
- **Node.js runtime:** `v24.22.3`
- **PostgreSQL:** `PostgreSQL 16.16 (Debian 16.16-1.pgdg12+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14+deb12u1) 12.2.0, 64-bit` (kết nối cục bộ `127.0.0.1:55432`)
- **API target:** bản build `node apps/api/dist/main.js` chạy tại `http://127.0.0.1:3001`, cấu hình `pg.Pool` mặc định (`max: 10`, `connectionTimeoutMillis: 5000`, `idleTimeoutMillis: 30000`)
- **Công cụ tải:** `scripts/loadtest/run.mjs` dùng `fetch()` và `performance.now()` tích hợp của Node.js (không thêm dependency ngoài); mỗi tổ hợp `endpoint × concurrency` chạy `20` request warmup (bỏ qua) và `200` request đo thật, timeout `30,000 ms`.

---

## 2. Khối Lượng Dữ Liệu Seed (`aidevteam_test`)

Sinh bởi `scripts/loadtest/seed-volume.mjs` trong `99.59s`, kiểm chứng bằng `COUNT(*)` trên từng bảng:

| Bảng | Tổng số dòng (`COUNT(*)`) | Phân bố / Ghi chú |
|---|---:|---|
| `orgs` | `3` | `loadtest-org-1`, `loadtest-org-2`, `loadtest-org-3` |
| `users` | `3` | 3 user giả (`900000101`–`900000103`), benchmark dùng `loadtest-org-1` |
| `projects` | `60` | 20 project / org |
| `provider_accounts` | `6` | 2 account / org (`secret_ref` dạng `env:AIDEV_SECRET_*`) |
| `agents` | `30` | 10 agent / org (8 enabled, 2 disabled) |
| `workers` | `15` | 5 mock worker / org (4 enabled, 1 disabled) |
| `worker_instances` | `6` | 4 instance còn heartbeat, 2 instance đã stopped |
| `tasks` | `30,000` | 10,000 task / org (500 task / project), đủ 6 trạng thái |
| `agent_runs` | `100,000` | 50,000 ở `loadtest-org-1`, 25,000/org ở 2 org còn lại; trải đều 30 ngày (~200 `QUEUED`, ~100 `RUNNING` mỗi org, còn lại kết thúc với tỉ lệ 78% `SUCCEEDED`, 15% `FAILED`, 5% `CANCELLED`, 2% `INTERRUPTED`) |
| `audit_events` | `6,000` | 2,000 dòng / org |
| `release_manifests` | `300` | 100 manifest / org |
| `release_trains` | `300` | 100 train / org trong 14 ngày gần nhất |
| `release_approvals` | `600` | 200 approval / org (100 `uat`, 100 `production`) |
| `hotfixes` | `18` | 6 hotfix / org |
| `hotfix_events` | `18` | 6 event / org |
| `provider_usage` | `3,000` | 1,000 dòng / org trong tháng hiện tại (`Asia/Ho_Chi_Minh`) |

> **Lưu ý phân bố `agent_runs`:** Đặt `50,000` dòng tại `loadtest-org-1` khiến cửa sổ `7d` có ~`11,853` dòng (`> 10,000` giới hạn của `/metrics/runs`, kích hoạt `truncated: true`), trong khi cửa sổ `24h` có dưới `10,000` dòng (`truncated: false`). Từ migration `0050` (`agent_runs_one_active_per_task_uniq`), `seed-volume.mjs` chèn `agent_runs` theo đợt (tối đa 1 run mỗi task mỗi đợt, chuyển các run lịch sử sang trạng thái kết thúc trước khi chèn đợt tiếp theo và chèn 300 run active cuối cùng trên 300 task khác nhau) để giữ nguyên phân bố cuối cùng mà không vi phạm ràng buộc 1 run active mỗi task.

---

## 3. Kết Quả Đo Theo Endpoint × Mức Đồng Thời

Tất cả các phép đo được thực hiện trên `loadtest-org-1` (N = 200 request, warmup = 20).

| Endpoint | Concurrency | Requests | Errors (HTTP / Net) | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Avg Size (B) |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|
| `GET /dashboard` | 1 | 200 | 0 | 5.05 | 178.19 | 383.56 | 489.20 | 527.71 | 931 |
| `GET /dashboard` | 10 | 200 | 0 | 6.67 | 1465.54 | 2192.70 | 2801.67 | 3543.34 | 931 |
| `GET /dashboard` | 50 | 200 | 0 | 13.31 | 3384.32 | 4643.09 | 4968.84 | 5141.10 | 931 |
| `GET /portfolio?window=7d` | 1 | 200 | 0 | 2.62 | 321.55 | 742.82 | 939.05 | 985.45 | 15351 |
| `GET /portfolio?window=7d` | 10 | 200 | 0 | 2.23 | 4547.57 | 6693.20 | 7723.69 | 8508.42 | 15374 |
| `GET /portfolio?window=7d` | 50 | 200 | 500:40 | 6.07 | 7936.82 | 9340.03 | 9887.28 | 10292.76 | 12315 |
| `GET /portfolio?window=30d` | 1 | 200 | 0 | 0.83 | 991.80 | 2235.41 | 2755.86 | 3109.62 | 15429 |
| `GET /portfolio?window=30d` | 10 | 200 | TimeoutError:1, TypeError:7 | 0.77 | 11473.35 | 22267.29 | 27604.33 | 30021.48 | 15432 |
| `GET /portfolio?window=30d` | 50 | 200 | 500:112, TypeError:13, TimeoutError:63 | 2.08 | 20818.25 | 30079.11 | 30174.71 | 30175.23 | 1541 |
| `GET /metrics/runs?window=24h` | 1 | 200 | 0 | 12.15 | 66.74 | 151.78 | 255.86 | 555.19 | 1246 |
| `GET /metrics/runs?window=24h` | 10 | 200 | 0 | 21.78 | 389.30 | 944.22 | 1611.86 | 1688.67 | 1246 |
| `GET /metrics/runs?window=24h` | 50 | 200 | 0 | 12.40 | 3312.97 | 5863.66 | 7102.26 | 7757.81 | 1246 |
| `GET /metrics/runs?window=7d` | 1 | 200 | 0 | 2.83 | 333.65 | 640.80 | 873.00 | 1136.74 | 1252 |
| `GET /metrics/runs?window=7d` | 10 | 200 | 0 | 2.70 | 3433.62 | 6615.29 | 8294.80 | 8381.79 | 1252 |
| `GET /metrics/runs?window=7d` | 50 | 200 | 500:35 | 5.44 | 8426.81 | 11379.32 | 12911.96 | 14137.97 | 1042 |
| `GET /usage` | 1 | 200 | 0 | 47.96 | 16.81 | 34.77 | 76.38 | 111.19 | 3045 |
| `GET /usage` | 10 | 200 | 0 | 72.40 | 132.53 | 181.89 | 198.96 | 214.06 | 3045 |
| `GET /usage` | 50 | 200 | 0 | 71.58 | 664.62 | 850.47 | 882.58 | 928.30 | 3045 |
| `GET /stats/projects` | 1 | 200 | 0 | 29.42 | 30.98 | 60.26 | 68.50 | 110.52 | 3351 |
| `GET /stats/projects` | 10 | 200 | 0 | 52.57 | 179.99 | 289.39 | 349.92 | 376.87 | 3351 |
| `GET /stats/projects` | 50 | 200 | 0 | 48.13 | 988.03 | 1158.18 | 1265.60 | 1357.16 | 3351 |
| `GET /approvals` | 1 | 200 | 0 | 81.71 | 9.78 | 15.76 | 50.64 | 176.17 | 20588 |
| `GET /approvals` | 10 | 200 | 0 | 123.38 | 78.94 | 122.17 | 135.60 | 150.43 | 20588 |
| `GET /approvals` | 50 | 200 | 0 | 131.99 | 339.18 | 479.04 | 503.14 | 507.54 | 20588 |
| `GET /approvals/queues` | 1 | 200 | 0 | 47.85 | 18.49 | 36.58 | 49.83 | 72.90 | 29964 |
| `GET /approvals/queues` | 10 | 200 | 0 | 56.23 | 161.25 | 277.19 | 291.03 | 303.69 | 29964 |
| `GET /approvals/queues` | 50 | 200 | 0 | 51.11 | 963.45 | 1119.91 | 1140.49 | 1228.42 | 29964 |
| `GET /agents/monitor` | 1 | 200 | 0 | 39.76 | 21.23 | 39.60 | 72.46 | 239.53 | 2723 |
| `GET /agents/monitor` | 10 | 200 | 0 | 53.57 | 148.89 | 441.99 | 581.88 | 611.98 | 2723 |
| `GET /agents/monitor` | 50 | 200 | 0 | 72.24 | 682.26 | 777.14 | 794.30 | 808.71 | 2723 |
| `GET /tasks/search?q=task&limit=50` | 1 | 200 | 0 | 12.28 | 84.63 | 124.90 | 137.08 | 149.64 | 11196 |
| `GET /tasks/search?q=task&limit=50` | 10 | 200 | 0 | 16.62 | 587.45 | 813.55 | 1026.31 | 1083.95 | 11196 |
| `GET /tasks/search?q=task&limit=50` | 50 | 200 | 0 | 14.77 | 3266.91 | 4099.10 | 4176.99 | 4218.10 | 11196 |

- Cách tính: p50/p95/p99/max tính trên **mọi** request đo (kể cả request lỗi HTTP hoặc timeout phía client). Các dòng có lỗi vì vậy phản ánh cả thời gian chờ tới timeout (`30,000 ms`) và không so sánh trực tiếp với dòng không lỗi.
- Toàn bộ các trường hợp `c=1` và `c=10` đều **không có lỗi HTTP 5xx**.
- Tại `GET /portfolio?window=30d` (`c=10`), dù không có HTTP 5xx, đã xuất hiện 8 lỗi phía client (`TimeoutError: 1`, `TypeError: 7`) do độ trễ chạm ngưỡng timeout `30,000 ms` và ngắt kết nối keep-alive dưới áp lực tải.

---

## 4. `EXPLAIN (ANALYZE, BUFFERS)` Cho 3 Truy Vấn Chậm Nhất

### 4.1 Truy vấn 1: `GET /portfolio?window=30d` — lấy `agent_runs` theo project (`1161.621 ms`)

```text
Sort  (cost=13167.34..13208.68 rows=16538 width=111) (actual time=1130.702..1143.866 rows=49955 loops=1)
  Sort Key: ar.queued_at DESC, ar.id DESC
  Sort Method: external merge  Disk: 5240kB
  Buffers: shared hit=2030, temp read=655 written=656
  ->  Hash Left Join  (cost=3502.66..12008.56 rows=16538 width=111) (actual time=363.456..989.139 rows=49955 loops=1)
        ->  Hash Join  (cost=3501.53..11933.53 rows=16538 width=111) (actual time=363.254..974.534 rows=49955 loops=1)
              ->  Bitmap Heap Scan on agent_runs ar  (actual time=46.578..619.530 rows=49955 loops=1)
                    Recheck Cond: (org_id = '...'::uuid)
                    Filter: ((status = ANY ('{QUEUED,RUNNING}'::text[])) OR ((finished_at > ...) AND (finished_at <= ...)))
                    Rows Removed by Filter: 45
                    Buffers: shared hit=1491
                    ->  Bitmap Index Scan on agent_runs_worker_active_idx  (actual time=46.371..46.373 rows=50000 loops=1)
              ->  Hash  (actual time=316.657..316.664 rows=10000 loops=1)
                    ->  Index Only Scan using tasks_id_project_org_unique on tasks t  (actual time=0.059..297.860 rows=10000 loops=1)
        ->  Hash  (actual time=0.126..0.128 rows=6 loops=1)
              ->  Seq Scan on worker_instances wi  (actual time=0.070..0.072 rows=6 loops=1)
Planning Time: 13.554 ms
Execution Time: 1161.621 ms
```

- **Index 0036:** **Không dùng.** Do cửa sổ 30 ngày khớp ~99.9% dòng của `org_id` (`49,955 / 50,000`), planner bỏ qua `agent_runs_org_finished_at_idx` và dùng `agent_runs_worker_active_idx` theo cột đầu `org_id`, rồi lọc hậu kiểm trên heap.
- **Seq Scan:** Chỉ có trên bảng nhỏ `worker_instances` (`6` dòng). Không có Seq Scan trên `agent_runs` hay `tasks`, nhưng phép `Sort` tràn đĩa `5,240 kB` (`temp read=655 written=656`) và kéo toàn bộ `49,955` dòng về Node.js không giới hạn `LIMIT`.

### 4.2 Truy vấn 2: `GET /dashboard` — `runs7d` (`2040.968 ms`) & `recentRuns` (`46.143 ms`)

**2a. Thống kê run 7 ngày (`runs7dRes`):**

```text
Finalize GroupAggregate  (cost=9033.59..9035.13 rows=6 width=13) (actual time=2030.699..2040.311 rows=6 loops=1)
  Buffers: shared hit=7176 read=15
  ->  Gather Merge  (actual time=2030.689..2040.295 rows=16 loops=1)
        Workers Planned: 2, Workers Launched: 2
        ->  Partial HashAggregate  (actual time=1985.466..1985.467 rows=5 loops=3)
              ->  Parallel Seq Scan on agent_runs  (cost=0.00..8008.33 rows=5020 width=9) (actual time=1496.777..1984.221 rows=3950 loops=3)
                    Filter: ((org_id = '...'::uuid) AND (queued_at >= (now() - '7 days'::interval)))
                    Rows Removed by Filter: 29383
                    Buffers: shared hit=7160 read=15
Execution Time: 2040.968 ms
```

**2b. 5 run gần nhất (`recentRunsRes`):**

```text
Limit  (cost=10193.37..10196.05 rows=5 width=53) (actual time=38.219..45.565 rows=5 loops=1)
  Buffers: shared hit=7291
  ->  Nested Loop  (actual time=38.218..45.562 rows=5 loops=1)
        ->  Nested Loop  (actual time=38.208..45.547 rows=5 loops=1)
              ->  Gather Merge  (actual time=38.175..45.480 rows=5 loops=1)
                    ->  Sort  (actual time=21.727..21.757 rows=430 loops=3)
                          Sort Key: r.queued_at DESC, r.id DESC
                          ->  Parallel Seq Scan on agent_runs r  (actual time=0.009..11.024 rows=16667 loops=3)
                                Filter: (org_id = '...'::uuid)
                                Rows Removed by Filter: 16667
              ->  Index Scan using tasks_pkey on tasks t  (actual time=0.010..0.010 rows=1 loops=5)
        ->  Index Scan using projects_id_org_unique on projects p  (actual time=0.004..0.004 rows=1 loops=2)
Execution Time: 46.143 ms
```

- **Index 0036:** **Không dùng** vì cả hai truy vấn lọc/sắp xếp theo `queued_at` trong khi migration 0036 chỉ đánh index trên `finished_at`, `started_at` và `status IN ('QUEUED', 'RUNNING')`.
- **Seq Scan:** **Có `Parallel Seq Scan` trên bảng lớn `agent_runs` (100,000 dòng)** ở cả hai truy vấn của `/dashboard`, phải đọc qua `7,175+` buffer trang dữ liệu mỗi lần gọi `/dashboard`.

### 4.3 Truy vấn 3: `GET /metrics/runs?window=7d` (`33.380 ms` tại DB; `p50=333.65 ms` tại API)

```text
Limit  (cost=10617.47..10642.48 rows=10001 width=107) (actual time=29.700..31.441 rows=10001 loops=1)
  Buffers: shared hit=524
  ->  Sort  (actual time=29.698..30.435 rows=10001 loops=1)
        Sort Key: (CASE WHEN (ar.status = ANY ('{QUEUED,RUNNING}'::text[])) THEN 0 ELSE 1 END), (COALESCE(ar.finished_at, ar.started_at, ar.queued_at)) DESC, ar.id DESC
        Sort Method: quicksort  Memory: 1959kB
        ->  Hash Left Join  (actual time=1.478..12.205 rows=11853 loops=1)
              ->  Bitmap Heap Scan on agent_runs ar  (actual time=1.459..7.787 rows=11853 loops=1)
                    Buffers: shared hit=520
                    ->  BitmapOr  (actual time=1.368..1.370 rows=0 loops=1)
                          ->  Bitmap Index Scan on agent_runs_org_active_idx  (actual time=0.034..0.034 rows=300 loops=1)
                          ->  Bitmap Index Scan on agent_runs_org_finished_at_idx  (actual time=0.592..0.592 rows=11553 loops=1)
                          ->  Bitmap Index Scan on agent_runs_org_started_at_idx  (actual time=0.741..0.741 rows=11651 loops=1)
              ->  Hash  ->  Seq Scan on worker_instances wi  (actual time=0.006..0.008 rows=6 loops=1)
Execution Time: 33.380 ms
```

- **Index 0036:** **Có dùng đầy đủ cả 3 partial index của migration 0036** (`agent_runs_org_active_idx`, `agent_runs_org_finished_at_idx`, `agent_runs_org_started_at_idx`) qua `BitmapOr`.
- **Seq Scan:** Không có Seq Scan trên bảng lớn `agent_runs` (chỉ có trên `worker_instances` 6 dòng). Thời gian DB chỉ `33.380 ms`; phần lớn độ trễ API (`333.65 ms` p50 ở `c=1`) đến từ việc truyền `10,001` dòng qua kết nối pg, ánh xạ object và tính percentile trong Node.js.

*(Tham khảo bổ sung: `GET /tasks/search?q=task&limit=50` dùng `Bitmap Index Scan` trên `tasks_org_project_status_idx` theo `org_id`, rồi lọc `title ILIKE '%task%'` qua `10,000` task của org mất `19.374 ms` tại DB; dưới `c=50`, chạy song song cả truy vấn đếm `countSql` và `dataSql` khiến `p95` lên `4,099.10 ms`.)*

---

## 5. Giới Hạn Quan Sát Được

1. **Điểm gãy đồng thời theo nhóm endpoint:**
   - **Nhóm nhẹ** (`/approvals`, `/usage`, `/agents/monitor`, `/approvals/queues`, `/stats/projects`, `/metrics/runs?window=24h`, `/tasks/search`): chịu được đến **50 đồng thời** với **0 lỗi**; `/approvals` đạt đỉnh **131.99 req/s** (`p95 = 479.04 ms`).
   - **`/dashboard`:** Không có lỗi tới `c=50`, nhưng `p95` tăng từ `383.56 ms` (`c=1`) lên `2,192.70 ms` (`c=10`) và `4,643.09 ms` (`c=50`) do thực hiện 6 truy vấn song song mỗi request (trong đó có 2 `Parallel Seq Scan` trên `agent_runs`), nhanh chóng chiếm hết `max: 10` kết nối của `pg.Pool`.
   - **`/portfolio?window=7d` và `/metrics/runs?window=7d`:** Ổn định không lỗi HTTP ở `c=1` và `c=10` (`p95 = 6.69s` và `6.62s`), nhưng **bắt đầu trả lỗi HTTP 500 ở `c=50`** (`40/200` lỗi ở `/portfolio?window=7d`, `35/200` lỗi ở `/metrics/runs?window=7d`) do `pg.Pool` báo `timeout exceeded when trying to connect` sau `5,000 ms`. Lưu ý: hết kết nối trong pool hiện trả về **HTTP 500** chứ không phải `503`; nên cân nhắc trả `503` kèm `Retry-After` ở task sau (đề xuất, chưa sửa).
   - **`/portfolio?window=30d`:** Là điểm nghẽn lớn nhất. Ngay tại `c=1`, `p95 = 2,235.41 ms` (`0.83 req/s`); tới **`c=10` đã bắt đầu xuất hiện lỗi timeout/ngắt kết nối phía client** (`TimeoutError: 1`, `TypeError: 7`, `p95 = 22,267.29 ms`) và sụp đổ ở `c=50` (`188/200` lỗi).

2. **Ảnh hưởng của `truncated` ở `/metrics/runs`:**
   - Với `window=24h` (`truncated: false`, ~1,850 dòng): throughput đạt `12.15–21.78 req/s`, `p95 = 151.78 ms` (`c=1`), `0` lỗi ở `c=50`.
   - Với `window=7d` (`truncated: true`, bị cắt ở `10,000` dòng trên tổng ~`11,853` dòng): `p95` tăng **4.2×** ở `c=1` (`640.80 ms`), **7.0×** ở `c=10` (`6,615.29 ms`) và lỗi 500 ở `c=50`. Cờ `truncated: true` chặn việc tải vượt quá `10,000` dòng vào bộ nhớ Node.js, nhưng ngưỡng `10,000` dòng vẫn đủ nặng để bão hòa event loop đơn luồng khi đồng thời cao, đồng thời các chỉ số `failure_rate`/percentile khi `truncated: true` chỉ phản ánh `10,000` run mới nhất chứ không phải toàn bộ 7 ngày.

---

## 6. Ngân Sách Hiệu Năng Đề Xuất (`REQUIRES_OWNER_APPROVAL`)

> **Trạng thái:** `REQUIRES_OWNER_APPROVAL` — Đây là ngân sách đề xuất để theo dõi hồi quy hiệu năng, **không phải SLA/SLO cam kết**. Mọi ngưỡng đều dẫn trực tiếp từ số đo ở mục 3 trên cấu hình tham chiếu (100k `agent_runs`, 10k `tasks`/org, máy dev Windows).

| Endpoint | Mức đồng thời tham chiếu | p95 đo được (ms) | Ngân sách p95 đề xuất (`REQUIRES_OWNER_APPROVAL`) | Tỉ lệ lỗi cho phép |
|---|---:|---:|---:|---:|
| `GET /approvals`, `/usage`, `/agents/monitor`, `/approvals/queues`, `/stats/projects` | 10 | `122.17` – `441.99` | **≤ 600 ms** (riêng `/approvals` ≤ 200 ms) | 0% |
| `GET /metrics/runs?window=24h` | 10 | `944.22` | **≤ 1,200 ms** | 0% |
| `GET /tasks/search?q=task&limit=50` | 10 | `813.55` | **≤ 1,000 ms** | 0% |
| `GET /dashboard` | 1 | `383.56` | **≤ 500 ms** ở `c=1` (sau khi thêm index `queued_at` cần đo lại cho `c=10`) | 0% |
| `GET /metrics/runs?window=7d` | 1 | `640.80` | **≤ 800 ms** ở `c=1` (cảnh báo khi `c=10` vượt `6.6s` hiện tại) | 0% |
| `GET /portfolio?window=7d` | 1 | `742.82` | **≤ 1,000 ms** ở `c=1` | 0% |
| `GET /portfolio?window=30d` | 1 | `2,235.41` | **Chưa khuyến nghị đặt ngưỡng production** trước khi tối ưu tổng hợp SQL; chỉ dùng `≤ 2,500 ms` ở `c=1` làm baseline phát hiện hồi quy | 0% ở `c=1` |

---

## 7. Đề Xuất Tối Ưu Và Rủi Ro

### Đề xuất tối ưu (chưa sửa code trong phạm vi P7-08)
1. **Thêm index `(org_id, queued_at DESC, id DESC)` trên `agent_runs`:** Loại bỏ `Parallel Seq Scan` ở cả hai truy vấn `runs7d` và `recentRuns` của `GET /dashboard` (và giúp phần `ORDER BY` của `portfolio`).
2. **Đẩy tổng hợp sang SQL cho `GET /portfolio` và `GET /metrics/runs`:** Thay vì kéo `10,000`–`50,000` dòng thô về Node.js để tính count/percentile (`computePortfolioRunSummary` / `computeRunMetrics`), dùng `COUNT(*) FILTER (...)` và `percentile_cont(0.5 / 0.95) WITHIN GROUP (...)` ngay trong PostgreSQL. Điều này vừa giảm mạnh truyền tải mạng/JSON/GC, vừa loại bỏ lỗi lệch số liệu khi `truncated: true`.
3. **Giới hạn và cache ngắn (hoặc tăng `pg.Pool` có kiểm soát):** `pg.Pool` mặc định `max: 10` kết hợp với `Promise.all` (6 truy vấn/request ở `/dashboard` và `/portfolio`) khiến các endpoint nặng dễ chạm `connectionTimeoutMillis: 5000` ở `c=50`. Trên production, cần cân đối `max` theo số worker/API replica và `max_connections` của PostgreSQL; có thể cân nhắc `pg_trgm` GIN index trên `tasks.title` nếu số task/org vượt 50,000.

### Rủi ro & hạng mục `UNVERIFIED`
- **Môi trường VPS production:** `UNVERIFIED` — toàn bộ số đo thực hiện trên Windows 10 (i5-7200U, RAM 8 GB còn ~928 MB trống), không phản ánh I/O đĩa, CPU hay mạng trên VPS Linux.
- **Độ chính xác khi `truncated: true` trên `/metrics/runs?window=7d`:** Khi org có >10,000 run trong 7 ngày, metric trả về bị cắt ở 10,000 dòng mới nhất.
- **Endpoint ghi (`POST`/`PATCH`), Web Next.js SSR (`apps/web`), và tải dài hạn (soak test >1 giờ):** `UNVERIFIED` — ngoài phạm vi đọc của benchmark P7-08.

---

## 8. Đo lại khi QA (Claude, 07/12/2026)

Mục đích: kiểm chứng số đo ở mục 3 là thật và tái lập được. Cùng máy, cùng phiên bản Node/PostgreSQL; DB riêng `aidevteam_qa_p708_test` seed lại bằng `seed-volume.mjs` (`COUNT(*)`: `agent_runs=100000`, `tasks=30000`, `audit_events=6000`); api đã build chạy ở `http://127.0.0.1:3011` với biến môi trường giả; N = 100, warmup = 10.

| Endpoint | c | Lỗi | p50 (ms) | p95 (ms) |
|---|---:|---|---:|---:|
| `GET /dashboard` | 1 | 0 | 139.62 | 296.56 |
| `GET /dashboard` | 10 | 0 | 716.90 | 1346.16 |
| `GET /dashboard` | 50 | 0 | 4604.24 | 6000.51 |
| `GET /portfolio?window=7d` | 1 | 0 | 465.92 | 716.45 |
| `GET /portfolio?window=7d` | 10 | 0 | 3255.32 | 5857.37 |
| `GET /portfolio?window=7d` | 50 | 500:23 | 7578.06 | 8883.91 |
| `GET /usage` | 1 | 0 | 10.64 | 14.32 |
| `GET /usage` | 10 | 0 | 60.43 | 81.83 |
| `GET /usage` | 50 | 0 | 307.93 | 398.83 |

- Cùng bậc độ lớn với mục 3; mức chênh (đến ~2×) cho thấy số đo trên máy dev này dao động đáng kể giữa các lần chạy. Ngân sách ở mục 6 nên được đo lại nhiều lần trên môi trường đích trước khi Owner duyệt.
- Lỗi 500 ở `/portfolio?window=7d` `c=50` tái lập: log api có đúng `23` dòng `timeout exceeded when trying to connect`, khớp `23` phản hồi 500.
- Log api và file JSON kết quả không chứa cookie session (`grep` đếm `0`).

---

## 9. Sau PERF-01

Đo trên cùng máy dev (`Windows 10`, `Intel(R) Core(TM) i5-7200U @ 2.50GHz`, `8,089 MB` RAM, Node `v24.22.3`, PostgreSQL `16.16` tại `127.0.0.1:55432`) trong cùng phiên làm việc với DB riêng `aidevteam_perf01_test` seed bởi `scripts/loadtest/seed-volume.mjs` (100,000 `agent_runs`, 30,000 `tasks`, 3 org, 60 project; `N = 200`, `warmup = 20`, `c = 1, 10, 50`).

- **Tiến trình chạy nền trên máy khi đo:** PostgreSQL / `vmmem`, `agy`, `Antigravity IDE`, `claude`, `firefox`, `msedge`, Windows Defender (`MsMpEng`); RAM trống còn ~`1,407 MB`.
- **Thời gian đo:**
  - **Trước** (code `main` tại `7617f36`): `2026-12-07T09:23:55Z` – `2026-12-07T09:38:34Z`.
  - **Sau** (branch `ai/PERF-01-perf-fixes` với migration `0038`, tổng hợp SQL cho `/portfolio` + `/metrics/runs`, và `PoolTimeoutExceptionFilter` 503): `2026-12-07T09:50:11Z` – `2026-12-07T09:52:46Z`.

### 9.1 Bảng So Sánh Trước / Sau PERF-01

| Endpoint | c | Trước: Lỗi | Trước: req/s | Trước: p50 (ms) | Trước: p95 (ms) | Sau: Lỗi | Sau: req/s | Sau: p50 (ms) | Sau: p95 (ms) |
|---|---:|---|---:|---:|---:|---|---:|---:|---:|
| `GET /dashboard` | 1 | 0 | 6.85 | 146.18 | 226.87 | 0 | 45.11 | 19.85 | 36.63 |
| `GET /dashboard` | 10 | 0 | 11.06 | 883.54 | 1427.61 | 0 | 60.88 | 150.71 | 263.41 |
| `GET /dashboard` | 50 | 0 | 11.44 | 3657.80 | 6058.33 | 0 | 64.63 | 681.07 | 1022.98 |
| `GET /portfolio?window=7d` | 1 | 0 | 3.82 | 229.61 | 464.22 | 0 | 21.22 | 36.91 | 90.97 |
| `GET /portfolio?window=7d` | 10 | 0 | 3.49 | 2390.67 | 5371.94 | 0 | 25.46 | 390.12 | 586.55 |
| `GET /portfolio?window=7d` | 50 | 500:111 | 6.97 | 6588.09 | 9059.81 | 0 | 38.30 | 1222.84 | 1771.51 |
| `GET /portfolio?window=30d` | 1 | 0 | 0.89 | 996.24 | 2113.39 | 0 | 9.54 | 90.42 | 199.55 |
| `GET /portfolio?window=30d` | 10 | TypeError:7 | 1.07 | 8838.30 | 14532.60 | 0 | 13.61 | 633.55 | 1433.97 |
| `GET /portfolio?window=30d` | 50 | 500:149 | 5.36 | 8160.99 | 10401.50 | 0 | 12.85 | 3572.38 | 5111.46 |
| `GET /metrics/runs?window=24h` | 1 | 0 | 24.34 | 36.37 | 64.60 | 0 | 47.08 | 16.96 | 44.71 |
| `GET /metrics/runs?window=24h` | 10 | 0 | 31.17 | 295.91 | 513.24 | 0 | 57.10 | 176.68 | 274.60 |
| `GET /metrics/runs?window=24h` | 50 | 0 | 30.70 | 1461.99 | 2088.93 | 0 | 62.36 | 748.27 | 1080.67 |
| `GET /metrics/runs?window=7d` | 1 | 0 | 4.87 | 178.79 | 359.38 | 0 | 10.32 | 79.69 | 209.84 |
| `GET /metrics/runs?window=7d` | 10 | 0 | 7.14 | 1372.94 | 2198.76 | 0 | 17.65 | 469.75 | 988.01 |
| `GET /metrics/runs?window=7d` | 50 | 500:3 | 5.17 | 8463.47 | 13141.63 | 0 | 22.33 | 1834.04 | 3437.03 |

- Ở `c=50` sau tối ưu: **0 lỗi** trên cả 5 endpoint (không còn HTTP `500` hay lỗi mạng `TypeError`).
- `GET /metrics/runs?window=7d` (và `24h`) sau PERF-01 trả `truncated: false` ở mọi mức đồng thời vì toàn bộ cửa sổ được tổng hợp trực tiếp bằng SQL.

### 9.2 `EXPLAIN (ANALYZE, BUFFERS)` Sau Migration 0038 (`/dashboard`)

**`runs7d` (warm cache; lần chạy cold ngay sau `CREATE INDEX` mất `126.120 ms` với `shared hit=339 read=88`):**

```text
HashAggregate  (cost=8204.92..8204.99 rows=6 width=13) (actual time=5.354..5.358 rows=6 loops=1)
  Group Key: status
  Batches: 1  Memory Usage: 24kB
  Buffers: shared hit=427
  ->  Bitmap Heap Scan on agent_runs  (cost=465.82..8145.70 rows=11844 width=9) (actual time=0.883..3.415 rows=11859 loops=1)
        Recheck Cond: ((org_id = 'ad9bb88a-1e0f-4a23-9e0f-6b7d95a33a0b'::uuid) AND (queued_at >= (now() - '7 days'::interval)))
        Heap Blocks: exact=339
        Buffers: shared hit=427
        ->  Bitmap Index Scan on agent_runs_org_queued_at_idx  (cost=0.00..462.86 rows=11844 width=0) (actual time=0.841..0.841 rows=11859 loops=1)
              Index Cond: ((org_id = 'ad9bb88a-1e0f-4a23-9e0f-6b7d95a33a0b'::uuid) AND (queued_at >= (now() - '7 days'::interval)))
              Buffers: shared hit=88
Planning Time: 0.847 ms
Execution Time: 5.414 ms
```

- **Không còn `Seq Scan` trên `agent_runs`:** `runs7d` chuyển từ `Parallel Seq Scan` (`7,175+` buffer, `2,040.968 ms` ở mục 4.2) sang `Bitmap Index Scan on agent_runs_org_queued_at_idx` (`427` buffer, `5.414 ms` warm).
- **`recentRuns`:** sử dụng `Index Scan using agent_runs_org_queued_at_idx` (chỉ đọc `8` buffer trên `agent_runs`, tổng `32` buffer, `Execution Time: 2.079 ms` so với `46.143 ms` trước đó).


