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

Mặc định trong mã nguồn (`apps/api/src/config.ts`) và `.env.example`, các ngưỡng đều là `null` (`CHƯA CẤU HÌNH`). Theo quyết định Owner ngày 21/12/2026 (`D-2026-12-21-12`, PR #323 chờ merge), 2 ngưỡng đã được duyệt cho production và 2 ngưỡng giữ `CHƯA CẤU HÌNH`:

| Quy tắc (`rule`) | Biến môi trường | Kiểu hợp lệ | Giá trị production (`D-2026-12-21-12`) | Giá trị đo (`value`) |
|---|---|---|---|---|
| `failure_rate_above` | `RUN_ALERT_FAILURE_RATE` | Số thực trong `[0, 1]` | **`0.2`** *(tỷ lệ run lỗi > 20%, code so sánh `>`)* | `failure_rate` |
| `queue_wait_p95_above_ms` | `RUN_ALERT_QUEUE_WAIT_P95_MS` | Số nguyên `>= 0` (ms) | `CHƯA CẤU HÌNH` *(chưa duyệt)* | `queue_wait_ms.p95` |
| `queued_max_age_ms` | `RUN_ALERT_QUEUED_MAX_AGE_MS` | Số nguyên `>= 0` (ms) | **`1800000`** *(run chờ quá 30 phút)* | `now - oldest_due_queued_at` (ms), hoặc `null` nếu `backlog.due = 0` |
| `running_unconfirmed_above` | `RUN_ALERT_RUNNING_UNCONFIRMED` | Số nguyên `>= 0` | `CHƯA CẤU HÌNH` *(chưa duyệt)* | `stuck.running_unconfirmed` |

Quy tắc đánh giá trạng thái (`state`):
1. `threshold === null` → `not_configured` (không đánh giá cảnh báo).
2. `value === null` → `no_data` (không có mẫu để đánh giá; **không** coi là `ok`).
3. `value > threshold` → `firing`.
4. `value <= threshold` → `ok`.

### Cấu hình trên VPS và xác nhận (operator thực hiện)

1. Thêm 2 biến đã duyệt vào `/etc/aidevteam/app.env` trên VPS (giữ nguyên chưa đặt `RUN_ALERT_QUEUE_WAIT_P95_MS` và `RUN_ALERT_RUNNING_UNCONFIRMED`):
   ```ini
   RUN_ALERT_FAILURE_RATE=0.2
   RUN_ALERT_QUEUED_MAX_AGE_MS=1800000
   ```
2. Tái tạo container `api` để nạp lại `app.env` (không chỉ dùng `restart` vì `docker compose restart` không đọc lại `env_file`):
   ```bash
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d --force-recreate api
   ```
3. Xác nhận qua `GET /metrics/runs?window=24h` (session đã đăng nhập có quyền `dashboard:read`, hoặc mở màn hình `/metrics`):
   - Trong object `thresholds`: `thresholds.failure_rate_above` = `0.2`, `thresholds.queued_max_age_ms` = `1800000`; còn `thresholds.queue_wait_p95_above_ms` và `thresholds.running_unconfirmed_above` vẫn là `null`.
   - Trong mảng `alerts` (mỗi phần tử gồm `{ rule, state, value, threshold }`):
     - Phần tử có `rule: "failure_rate_above"` có `threshold: 0.2` và `state` không còn `"not_configured"` (chuyển sang `"ok"`, `"firing"`, hoặc `"no_data"`).
     - Phần tử có `rule: "queued_max_age_ms"` có `threshold: 1800000` và `state` không còn `"not_configured"` (chuyển sang `"ok"`, `"firing"`, hoặc `"no_data"`).
     - Hai phần tử `rule: "queue_wait_p95_above_ms"` và `rule: "running_unconfirmed_above"` giữ `state: "not_configured"` và `threshold: null`.
   - Trong object `stuck`: `stuck.queued_over_threshold` trả về số nguyên `>= 0` (thay vì `null`).

## 4. Index cơ sở dữ liệu (Migration 0036)

Migration `0036_agent_runs_metrics_idx` bổ sung 3 partial/composite index trên `agent_runs` (`agent_runs_org_active_idx`, `agent_runs_org_finished_at_idx`, `agent_runs_org_started_at_idx`) mà không sửa cấu trúc bảng. Kết quả `EXPLAIN` trên dữ liệu lịch sử cho thấy PostgreSQL dùng `BitmapOr` quét đúng các nhánh theo `org_id` + cửa sổ thời gian thay vì quét toàn bộ lịch sử run của tổ chức qua `agent_runs_worker_active_idx`.
