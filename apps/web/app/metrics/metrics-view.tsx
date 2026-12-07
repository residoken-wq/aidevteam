import type { RunAlertRule, RunAlertState, RunMetricsResponse } from "@aidevteam/contracts";
import Link from "next/link";

export const ALERT_STATE_META: Record<
  RunAlertState,
  { label: string; background: string; color: string; border: string; fontWeight: number }
> = {
  firing: {
    label: "Đang kích hoạt (firing)",
    background: "#ffebe9",
    color: "#a40e26",
    border: "1px solid #ff8182",
    fontWeight: 700,
  },
  ok: {
    label: "Bình thường (ok)",
    background: "#dafbe1",
    color: "#116329",
    border: "1px solid #4ac26b",
    fontWeight: 600,
  },
  not_configured: {
    label: "Chưa cấu hình ngưỡng",
    background: "#eaeef2",
    color: "#57606a",
    border: "1px solid #afb8c1",
    fontWeight: 600,
  },
  no_data: {
    label: "Không có dữ liệu",
    background: "#fff8c5",
    color: "#7d4e00",
    border: "1px solid #d4a72c",
    fontWeight: 600,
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
    <div>
      <p data-testid="metrics-window-selector">
        Cửa sổ thời gian:{" "}
        <Link
          href="/metrics?window=24h"
          data-testid="metrics-window-24h"
          aria-current={data.window === "24h" ? "page" : undefined}
          style={{ fontWeight: data.window === "24h" ? 700 : 400 }}
        >
          24 giờ (24h)
        </Link>{" "}
        ·{" "}
        <Link
          href="/metrics?window=7d"
          data-testid="metrics-window-7d"
          aria-current={data.window === "7d" ? "page" : undefined}
          style={{ fontWeight: data.window === "7d" ? 700 : 400 }}
        >
          7 ngày (7d)
        </Link>
      </p>

      <p data-testid="metrics-generated-at">Số liệu tính lúc {formatUtcAndVn(data.generated_at)}</p>

      {data.truncated ? (
        <div
          role="status"
          data-testid="metrics-truncated-warning"
          style={{
            padding: "0.75rem 1rem",
            marginBottom: "1rem",
            borderRadius: "6px",
            backgroundColor: "#fff8c5",
            color: "#7d4e00",
            border: "1px solid #d4a72c",
            fontWeight: 600,
          }}
        >
          Cảnh báo: Số lượng lượt chạy vượt quá giới hạn truy vấn nên số liệu đang hiển thị một phần (đã bị cắt theo LIMIT).
        </div>
      ) : null}

      <section style={{ marginBottom: "1.5rem" }} data-testid="metrics-summary-cards">
        <h2>Tổng quan thực thi ({data.window})</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "0.75rem" }}>
          <div style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }} data-testid="card-failure-rate">
            <h3>Tỉ lệ lỗi</h3>
            <p>
              <strong>{formatFailureRate(data.failure_rate)}</strong>
            </p>
            <p style={{ fontSize: "0.85rem", color: "#57606a" }}>
              Công thức: FAILED / (SUCCEEDED + FAILED). CANCELLED và INTERRUPTED không tính vào mẫu.
            </p>
          </div>

          <div style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }} data-testid="card-queue-wait">
            <h3>Độ trễ chờ (queue_wait_ms)</h3>
            <p>Số mẫu: {data.queue_wait_ms.count}</p>
            <p>p50: <strong>{formatMs(data.queue_wait_ms.p50)}</strong></p>
            <p>p95: <strong>{formatMs(data.queue_wait_ms.p95)}</strong></p>
            <p>max: <strong>{formatMs(data.queue_wait_ms.max)}</strong></p>
          </div>

          <div style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }} data-testid="card-run-duration">
            <h3>Thời gian chạy (run_duration_ms)</h3>
            <p>Số mẫu: {data.run_duration_ms.count}</p>
            <p>p50: <strong>{formatMs(data.run_duration_ms.p50)}</strong></p>
            <p>p95: <strong>{formatMs(data.run_duration_ms.p95)}</strong></p>
            <p>max: <strong>{formatMs(data.run_duration_ms.max)}</strong></p>
          </div>

          <div style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }} data-testid="card-backlog">
            <h3>Backlog hàng đợi</h3>
            <p>Đến hạn (due): <strong>{data.backlog.due}</strong></p>
            <p>Chờ retry: <strong>{data.backlog.waiting_retry}</strong></p>
            <p>QUEUED đến hạn lâu nhất: {formatUtcAndVn(data.backlog.oldest_due_queued_at)}</p>
          </div>

          <div style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }} data-testid="card-stuck">
            <h3>Run kẹt</h3>
            <p>
              RUNNING mất xác nhận heartbeat/lease: <strong>{data.stuck.running_unconfirmed}</strong>
            </p>
            <p>
              QUEUED quá ngưỡng chờ:{" "}
              <strong>
                {data.stuck.queued_over_threshold === null ? "Chưa cấu hình ngưỡng" : data.stuck.queued_over_threshold}
              </strong>
            </p>
            <p style={{ fontSize: "0.85rem", color: "#57606a" }}>Ngưỡng stale heartbeat: {data.stale_ms} ms</p>
          </div>
        </div>
      </section>

      <section style={{ marginBottom: "1.5rem" }} data-testid="metrics-counts-section">
        <h2>Số lượng theo trạng thái</h2>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "2px solid #d0d7de", textAlign: "left" }}>
              <th style={{ padding: "0.5rem" }}>QUEUED</th>
              <th style={{ padding: "0.5rem" }}>RUNNING</th>
              <th style={{ padding: "0.5rem" }}>SUCCEEDED</th>
              <th style={{ padding: "0.5rem" }}>FAILED</th>
              <th style={{ padding: "0.5rem" }}>CANCELLED</th>
              <th style={{ padding: "0.5rem" }}>INTERRUPTED</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={{ padding: "0.5rem" }}>{data.counts.QUEUED}</td>
              <td style={{ padding: "0.5rem" }}>{data.counts.RUNNING}</td>
              <td style={{ padding: "0.5rem" }}>{data.counts.SUCCEEDED}</td>
              <td style={{ padding: "0.5rem" }}>{data.counts.FAILED}</td>
              <td style={{ padding: "0.5rem" }}>{data.counts.CANCELLED}</td>
              <td style={{ padding: "0.5rem" }}>{data.counts.INTERRUPTED}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section style={{ marginBottom: "1.5rem" }} data-testid="metrics-top-errors-section">
        <h2>Top mã lỗi</h2>
        {data.top_error_codes.length === 0 ? (
          <p data-testid="metrics-top-errors-empty">Chưa có mã lỗi nào trong cửa sổ.</p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #d0d7de", textAlign: "left" }}>
                <th style={{ padding: "0.5rem" }}>Mã lỗi</th>
                <th style={{ padding: "0.5rem" }}>Số lần</th>
              </tr>
            </thead>
            <tbody>
              {data.top_error_codes.map((item) => (
                <tr key={item.error_code} style={{ borderBottom: "1px solid #eee" }}>
                  <td style={{ padding: "0.5rem" }}>
                    <code>{item.error_code}</code>
                  </td>
                  <td style={{ padding: "0.5rem" }}>{item.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section style={{ marginBottom: "1.5rem" }} data-testid="metrics-alerts-section">
        <h2>Cảnh báo</h2>
        <p data-testid="metrics-alerts-notice" style={{ fontWeight: 600 }}>
          Cảnh báo chỉ hiển thị, chưa gửi thông báo.
        </p>
        <table data-testid="metrics-alerts-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "2px solid #d0d7de", textAlign: "left" }}>
              <th style={{ padding: "0.5rem" }}>Quy tắc</th>
              <th style={{ padding: "0.5rem" }}>Trạng thái</th>
              <th style={{ padding: "0.5rem" }}>Giá trị hiện tại</th>
              <th style={{ padding: "0.5rem" }}>Ngưỡng cấu hình</th>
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
                  style={{
                    borderBottom: "1px solid #eee",
                    backgroundColor: alert.state === "firing" ? "#fff5f5" : undefined,
                  }}
                >
                  <td style={{ padding: "0.5rem" }}>
                    <div>{ALERT_RULE_LABELS[alert.rule]}</div>
                    <div style={{ fontSize: "0.8rem", color: "#57606a" }}>
                      <code>{alert.rule}</code>
                    </div>
                  </td>
                  <td style={{ padding: "0.5rem" }}>
                    <span
                      data-state={alert.state}
                      style={{
                        display: "inline-block",
                        padding: "0.125rem 0.5rem",
                        borderRadius: "999px",
                        fontSize: "0.85rem",
                        backgroundColor: meta.background,
                        color: meta.color,
                        border: meta.border,
                        fontWeight: meta.fontWeight,
                      }}
                    >
                      {meta.label}
                    </span>
                  </td>
                  <td style={{ padding: "0.5rem" }}>{formatAlertValue(alert.rule, alert.value)}</td>
                  <td style={{ padding: "0.5rem" }}>{formatAlertValue(alert.rule, alert.threshold)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
