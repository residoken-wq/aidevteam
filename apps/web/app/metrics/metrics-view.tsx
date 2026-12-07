import type { RunAlertRule, RunAlertState, RunMetricsResponse } from "@aidevteam/contracts";
import Link from "next/link";
import { TableWrap } from "../components/ui";

export const ALERT_STATE_META: Record<
  RunAlertState,
  { label: string; badgeClass: string }
> = {
  firing: {
    label: "Đang kích hoạt (firing)",
    badgeClass: "badge badge-danger",
  },
  ok: {
    label: "Bình thường (ok)",
    badgeClass: "badge badge-success",
  },
  not_configured: {
    label: "Chưa cấu hình ngưỡng",
    badgeClass: "badge badge-neutral",
  },
  no_data: {
    label: "Không có dữ liệu",
    badgeClass: "badge badge-warning",
  },
};

const ALERT_RULE_LABELS: Record<RunAlertRule, string> = {
  failure_rate_above: "Tỉ lệ lỗi vượt ngưỡng",
  queue_wait_p95_above_ms: "Độ trễ chờ hàng đợi p95 vượt ngưỡng (ms)",
  queued_max_age_ms: "Tuổi run QUEUED đến hạn lâu nhất vượt ngưỡng (ms)",
  running_unconfirmed_above: "Số run RUNNING mất xác nhận heartbeat/lease vượt ngưỡng",
};

export function formatUtcAndVn(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const utc = d.toISOString();
  const vn = d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  return `${utc} (giờ Việt Nam: ${vn} UTC+7)`;
}

function formatMs(value: number | null): string {
  return value === null ? "—" : `${value} ms`;
}

function formatFailureRate(rate: number | null): string {
  return rate === null ? "Không có dữ liệu" : `${(rate * 100).toFixed(1)}% (${rate.toFixed(4)})`;
}

function formatAlertValue(rule: RunAlertRule, value: number | null): string {
  if (value === null) return "—";
  if (rule === "failure_rate_above") return `${(value * 100).toFixed(1)}% (${value.toFixed(4)})`;
  if (rule === "running_unconfirmed_above") return String(value);
  return `${value} ms`;
}

export function RunMetricsView({ data }: { data: RunMetricsResponse }) {
  return (
    <div className="stack">
      <p data-testid="metrics-window-selector" className="cluster">
        <span>Cửa sổ thời gian:</span>
        <Link
          href="/metrics?window=24h"
          data-testid="metrics-window-24h"
          aria-current={data.window === "24h" ? "page" : undefined}
          className={data.window === "24h" ? "active-link" : undefined}
        >
          24 giờ (24h)
        </Link>{" "}
        ·{" "}
        <Link
          href="/metrics?window=7d"
          data-testid="metrics-window-7d"
          aria-current={data.window === "7d" ? "page" : undefined}
          className={data.window === "7d" ? "active-link" : undefined}
        >
          7 ngày (7d)
        </Link>
      </p>

      <p data-testid="metrics-generated-at">Số liệu tính lúc {formatUtcAndVn(data.generated_at)}</p>

      {data.truncated ? (
        <div
          role="status"
          data-testid="metrics-truncated-warning"
          className="banner-warning font-semibold"
        >
          Cảnh báo: Số lượng lượt chạy vượt quá giới hạn truy vấn nên số liệu đang hiển thị một phần (đã bị cắt theo LIMIT).
        </div>
      ) : null}

      <section className="section-block" data-testid="metrics-summary-cards">
        <h2>Tổng quan thực thi ({data.window})</h2>
        <div className="grid">
          <div className="card-compact" data-testid="card-failure-rate">
            <h3>Tỉ lệ lỗi</h3>
            <p>
              <strong className="tabular-nums">{formatFailureRate(data.failure_rate)}</strong>
            </p>
            <p className="text-sm muted">
              Công thức: FAILED / (SUCCEEDED + FAILED). CANCELLED và INTERRUPTED không tính vào mẫu.
            </p>
          </div>

          <div className="card-compact" data-testid="card-queue-wait">
            <h3>Độ trễ chờ (queue_wait_ms)</h3>
            <p>Số mẫu: <span className="tabular-nums">{data.queue_wait_ms.count}</span></p>
            <p>p50: <strong className="tabular-nums">{formatMs(data.queue_wait_ms.p50)}</strong></p>
            <p>p95: <strong className="tabular-nums">{formatMs(data.queue_wait_ms.p95)}</strong></p>
            <p>max: <strong className="tabular-nums">{formatMs(data.queue_wait_ms.max)}</strong></p>
          </div>

          <div className="card-compact" data-testid="card-run-duration">
            <h3>Thời gian chạy (run_duration_ms)</h3>
            <p>Số mẫu: <span className="tabular-nums">{data.run_duration_ms.count}</span></p>
            <p>p50: <strong className="tabular-nums">{formatMs(data.run_duration_ms.p50)}</strong></p>
            <p>p95: <strong className="tabular-nums">{formatMs(data.run_duration_ms.p95)}</strong></p>
            <p>max: <strong className="tabular-nums">{formatMs(data.run_duration_ms.max)}</strong></p>
          </div>

          <div className="card-compact" data-testid="card-backlog">
            <h3>Backlog hàng đợi</h3>
            <p>Đến hạn (due): <strong className="tabular-nums">{data.backlog.due}</strong></p>
            <p>Chờ retry: <strong className="tabular-nums">{data.backlog.waiting_retry}</strong></p>
            <p>QUEUED đến hạn lâu nhất: {formatUtcAndVn(data.backlog.oldest_due_queued_at)}</p>
          </div>

          <div className="card-compact" data-testid="card-stuck">
            <h3>Run kẹt</h3>
            <p>
              RUNNING mất xác nhận heartbeat/lease: <strong className="tabular-nums">{data.stuck.running_unconfirmed}</strong>
            </p>
            <p>
              QUEUED quá ngưỡng chờ:{" "}
              <strong className="tabular-nums">
                {data.stuck.queued_over_threshold === null ? "Chưa cấu hình ngưỡng" : data.stuck.queued_over_threshold}
              </strong>
            </p>
            <p className="text-sm muted">Ngưỡng stale heartbeat: {data.stale_ms} ms</p>
          </div>
        </div>
      </section>

      <section className="section-block" data-testid="metrics-counts-section">
        <h2>Số lượng theo trạng thái</h2>
        <TableWrap label="Số lượng run theo trạng thái">
          <table>
            <thead>
              <tr>
                <th>QUEUED</th>
                <th>RUNNING</th>
                <th>SUCCEEDED</th>
                <th>FAILED</th>
                <th>CANCELLED</th>
                <th>INTERRUPTED</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{data.counts.QUEUED}</td>
                <td>{data.counts.RUNNING}</td>
                <td>{data.counts.SUCCEEDED}</td>
                <td>{data.counts.FAILED}</td>
                <td>{data.counts.CANCELLED}</td>
                <td>{data.counts.INTERRUPTED}</td>
              </tr>
            </tbody>
          </table>
        </TableWrap>
      </section>

      <section className="section-block" data-testid="metrics-top-errors-section">
        <h2>Top mã lỗi</h2>
        {data.top_error_codes.length === 0 ? (
          <p data-testid="metrics-top-errors-empty">Chưa có mã lỗi nào trong cửa sổ.</p>
        ) : (
          <TableWrap label="Top mã lỗi run">
            <table>
              <thead>
                <tr>
                  <th>Mã lỗi</th>
                  <th>Số lần</th>
                </tr>
              </thead>
              <tbody>
                {data.top_error_codes.map((item) => (
                  <tr key={item.error_code}>
                    <td>
                      <code>{item.error_code}</code>
                    </td>
                    <td>{item.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>

      <section className="section-block" data-testid="metrics-alerts-section">
        <h2>Cảnh báo</h2>
        <p data-testid="metrics-alerts-notice" className="font-semibold">
          Cảnh báo chỉ hiển thị, chưa gửi thông báo.
        </p>
        <TableWrap label="Danh sách cảnh báo thực thi run">
          <table data-testid="metrics-alerts-table">
            <thead>
              <tr>
                <th>Quy tắc</th>
                <th>Trạng thái</th>
                <th>Giá trị hiện tại</th>
                <th>Ngưỡng cấu hình</th>
              </tr>
            </thead>
            <tbody>
              {data.alerts.map((alert) => {
                const meta = ALERT_STATE_META[alert.state];
                return (
                  <tr
                    key={alert.rule}
                    data-testid={`metrics-alert-${alert.rule}`}
                    data-state={alert.state}
                    className={alert.state === "firing" ? "row-firing" : undefined}
                  >
                    <td>
                      <div>{ALERT_RULE_LABELS[alert.rule]}</div>
                      <div className="text-xs muted">
                        <code>{alert.rule}</code>
                      </div>
                    </td>
                    <td>
                      <span data-state={alert.state} className={meta.badgeClass}>
                        {meta.label}
                      </span>
                    </td>
                    <td>{formatAlertValue(alert.rule, alert.value)}</td>
                    <td>{formatAlertValue(alert.rule, alert.threshold)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      </section>
    </div>
  );
}
