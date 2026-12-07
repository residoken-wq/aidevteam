# RUN_METRICS — Định nghĩa số liệu thực thi Run & cảnh báo chỉ hiển thị (P7-02)

> Tài liệu này định nghĩa các số liệu tại endpoint `GET /metrics/runs?window=24h|7d` và màn hình `/metrics`.
> Chỉ đọc, chỉ hiển thị. Không tự đặt giá trị SLA/SLO mặc định; không gửi thông báo (gửi thông báo thuộc P7-06).

---

## 1. Cửa sổ thời gian và biên truy vấn

- Tham số `window`: chỉ nhận `"24h"` (`86.400.000 ms`, mặc định) hoặc `"7d"` (`604.800.000 ms`). Giá trị khác trả HTTP `400`.
- Mốc `now` lấy từ PostgreSQL (`SELECT now()`).
- Cửa sổ thời gian là khoảng nửa mở `(now - windowMs, now]`:
  - Mốc đúng bằng `now - windowMs` **không** được tính vào cửa sổ;
  - Mốc lớn hơn `now - windowMs` (ví dụ sau biên 1 ms) và `<= now` được tính.
- Giới hạn truy vấn & tổng hợp (cập nhật PERF-01): toàn bộ cửa sổ thời gian được tổng hợp trực tiếp trong PostgreSQL (`COUNT(*) FILTER`, `percentile_disc`), không còn giới hạn `10.000` bản ghi. Trường `truncated` vẫn được giữ trong contract API để tương thích ngược và luôn trả `false`.

## 2. Định nghĩa từng số liệu

### `counts`
- `SUCCEEDED`, `FAILED`, `CANCELLED`, `INTERRUPTED`: số run có trạng thái tương ứng và `finished_at ∈ (now - windowMs, now]`.
- `QUEUED`, `RUNNING`: số run hiện đang ở trạng thái tương ứng (tính cả run được tạo trước cửa sổ nhưng vẫn đang chờ hoặc đang chạy).

### `failure_rate`
- Công thức:
  $$\text{failure\_rate} = \frac{\text{FAILED}}{\text{SUCCEEDED} + \text{FAILED}}$$
  tính trên các run kết thúc trong cửa sổ `(now - windowMs, now]`.
- Nếu mẫu số `SUCCEEDED + FAILED = 0`, trả `null` (không trả `0`).
- `CANCELLED` và `INTERRUPTED` được đếm riêng trong `counts`, **không** đưa vào tử số hay mẫu số của `failure_rate`.

### `queue_wait_ms`
- Tập mẫu: các run có `started_at ∈ (now - windowMs, now]` và `queued_at` hợp lệ.
- Giá trị từng mẫu: `max(0, started_at - queued_at)` (ms).
- Kết quả: `{ count, p50, p95, max }`. Khi `count = 0`, `p50`, `p95`, `max` đều là `null`.

### `run_duration_ms`
- Tập mẫu: các run có `finished_at ∈ (now - windowMs, now]` **và** `started_at IS NOT NULL`. (Run bị hủy từ `QUEUED` có `started_at = null` nên không tính.)
- Giá trị từng mẫu: `max(0, finished_at - started_at)` (ms).
- Kết quả: `{ count, p50, p95, max }`. Khi `count = 0`, `p50`, `p95`, `max` đều là `null`.

### Công thức Percentile (nearest-rank)
- Cho `N > 0` giá trị đã sắp xếp tăng dần $x_0 \le x_1 \le \dots \le x_{N-1}$ và phân vị $P \in (0, 100]$:
  - Thứ hạng (1-based): $\text{rank} = \lceil \frac{P}{100} \cdot N \rceil$
  - Chỉ số mảng (0-based): $\text{idx} = \min(N - 1, \max(0, \text{rank} - 1))$
  - Giá trị phân vị: $x_{\text{idx}}$

### `top_error_codes`
- Tối đa 5 mã `error_code` khác `NULL` và khác rỗng của các run có `finished_at ∈ (now - windowMs, now]`.
- Sắp xếp theo `count` giảm dần; khi bằng nhau thì sắp xếp theo `error_code` tăng dần.
- Không trả `log`, `output_summary`, `claim_token`, `workspace_path` hay `label` của `worker_instances`.

### `backlog`
- Chỉ xét các run đang có `status = 'QUEUED'`:
  - `due`: số run đã đến hạn xử lý (`available_at <= now`).
  - `waiting_retry`: số run đang chờ hết thời gian backoff để thử lại (`available_at > now`) — **không** tính vào `due`.
  - `oldest_due_queued_at`: `min(queued_at)` trong tập `due`, hoặc `null` nếu `due = 0`.

### `stuck`
- `running_unconfirmed`: số run `RUNNING` không xác nhận được qua hàm thuần `deriveLiveStatus` (P7-01, `packages/contracts/src/agent-monitor.ts`): thiếu lease, lease hết hạn (`lease_expires_at <= now`), thiếu `worker_instances`, instance đã dừng (`stopped_at IS NOT NULL`), hoặc heartbeat cuối `<= now - stale_ms`.
- `queued_over_threshold`: số run `QUEUED` đã đến hạn (`available_at <= now`) có tuổi chờ `now - queued_at > RUN_ALERT_QUEUED_MAX_AGE_MS` khi ngưỡng được cấu hình; trả `null` khi chưa cấu hình.

## 3. Quy tắc cảnh báo (chỉ hiển thị)

Mọi ngưỡng mặc định là `null` (`CHƯA CẤU HÌNH`) trong `apps/api/src/config.ts` và `.env.example`.

| Quy tắc (`rule`) | Biến môi trường | Kiểu hợp lệ | Giá trị đo (`value`) |
|---|---|---|---|
| `failure_rate_above` | `RUN_ALERT_FAILURE_RATE` | Số thực trong `[0, 1]` | `failure_rate` |
| `queue_wait_p95_above_ms` | `RUN_ALERT_QUEUE_WAIT_P95_MS` | Số nguyên `>= 0` (ms) | `queue_wait_ms.p95` |
| `queued_max_age_ms` | `RUN_ALERT_QUEUED_MAX_AGE_MS` | Số nguyên `>= 0` (ms) | `now - oldest_due_queued_at` (ms), hoặc `null` nếu `backlog.due = 0` |
| `running_unconfirmed_above` | `RUN_ALERT_RUNNING_UNCONFIRMED` | Số nguyên `>= 0` | `stuck.running_unconfirmed` |

Quy tắc đánh giá trạng thái (`state`):
1. `threshold === null` → `not_configured` (không đánh giá cảnh báo).
2. `value === null` → `no_data` (không có mẫu để đánh giá; **không** coi là `ok`).
3. `value > threshold` → `firing`.
4. `value <= threshold` → `ok`.

## 4. Index cơ sở dữ liệu (Migration 0036)

Migration `0036_agent_runs_metrics_idx` bổ sung 3 partial/composite index trên `agent_runs` (`agent_runs_org_active_idx`, `agent_runs_org_finished_at_idx`, `agent_runs_org_started_at_idx`) mà không sửa cấu trúc bảng. Kết quả `EXPLAIN` trên dữ liệu lịch sử cho thấy PostgreSQL dùng `BitmapOr` quét đúng các nhánh theo `org_id` + cửa sổ thời gian thay vì quét toàn bộ lịch sử run của tổ chức qua `agent_runs_worker_active_idx`.
