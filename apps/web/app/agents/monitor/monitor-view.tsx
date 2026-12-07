"use client";

import type { AgentMonitorResponse, LiveStatus } from "@aidevteam/contracts";
import { LIVE_STATUSES } from "@aidevteam/contracts";
import { useEffect, useState } from "react";
import { TableWrap } from "../../components/ui";

const POLL_INTERVAL_MS = 15_000;

export const LIVE_STATUS_META: Record<
  LiveStatus,
  { label: string; description: string; badgeClass: string }
> = {
  running: {
    label: "Đang chạy (running)",
    description: "Có ít nhất 1 run RUNNING với lease còn hạn và worker process có heartbeat mới.",
    badgeClass: "badge badge-success",
  },
  unknown: {
    label: "Không xác định (unknown)",
    description: "Run ghi RUNNING nhưng không xác nhận được heartbeat/lease; có thể process đã chết.",
    badgeClass: "badge badge-warning",
  },
  queued: {
    label: "Đang chờ (queued)",
    description: "Có run QUEUED và đang có worker process hoạt động để nhận việc.",
    badgeClass: "badge badge-info",
  },
  offline: {
    label: "Ngoại tuyến (offline)",
    description: "Không có worker process nào đang gửi heartbeat (số instance hoạt động = 0).",
    badgeClass: "badge badge-danger",
  },
  idle: {
    label: "Rảnh (idle)",
    description: "Có worker process đang hoạt động nhưng không có run QUEUED/RUNNING.",
    badgeClass: "badge badge-neutral",
  },
  disabled: {
    label: "Đã tắt (disabled)",
    description: "Worker/agent đã tắt hoặc đã lưu trữ và không còn run hoạt động.",
    badgeClass: "badge badge-neutral",
  },
};

export function formatUtcAndVn(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const utc = d.toISOString();
  const vn = d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  return `${utc} (giờ Việt Nam: ${vn} UTC+7)`;
}

function StatusBadge({ status, disabled }: { status: LiveStatus; disabled: boolean }) {
  const meta = LIVE_STATUS_META[status];
  return (
    <span className="cluster-sm">
      <span data-status={status} className={meta.badgeClass}>
        {meta.label}
      </span>
      {disabled && status !== "disabled" ? (
        <span className="badge badge-neutral">Đã tắt/lưu trữ</span>
      ) : null}
    </span>
  );
}

export function AgentMonitorView({ initialData }: { initialData: AgentMonitorResponse }) {
  const [data, setData] = useState<AgentMonitorResponse>(initialData);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    async function poll() {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/agents/monitor", { cache: "no-store" });
        if (res.ok && !cancelled) {
          const next = (await res.json()) as AgentMonitorResponse;
          setData(next);
        }
      } catch {
        // Ignore transient polling failures; next interval will retry.
      }
    }

    function syncPolling() {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        return;
      }
      if (timer === null) {
        timer = setInterval(() => {
          void poll();
        }, POLL_INTERVAL_MS);
      }
    }

    function handleVisibilityChange() {
      syncPolling();
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void poll();
      }
    }

    syncPolling();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (timer !== null) clearInterval(timer);
    };
  }, []);

  return (
    <div className="stack">
      {data.live_instance_count === 0 ? (
        <div
          role="status"
          data-testid="monitor-offline-banner"
          className="banner-danger font-semibold"
        >
          Không có worker process nào đang chạy. Run sẽ không được xử lý.
        </div>
      ) : null}

      <p data-testid="monitor-updated-at">
        Cập nhật lúc {formatUtcAndVn(data.generated_at)} · Tự tải lại mỗi 15 giây khi tab hiển thị.
      </p>
      <p data-testid="monitor-instance-summary">
        Worker process đang hoạt động: <strong className="tabular-nums">{data.live_instance_count}</strong> · Ngưỡng heartbeat cũ:{" "}
        <code>{data.stale_ms} ms</code>
      </p>

      <section className="section-block">
        <h2>Worker</h2>
        {data.workers.length === 0 ? (
          <p data-testid="monitor-workers-empty">Chưa có worker nào.</p>
        ) : (
          <TableWrap label="Bảng giám sát trạng thái worker">
            <table data-testid="monitor-workers-table">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Tên</th>
                  <th>Trạng thái</th>
                  <th>RUNNING (xác nhận)</th>
                  <th>RUNNING (chưa xác nhận)</th>
                  <th>QUEUED</th>
                  <th>QUEUED lâu nhất</th>
                  <th>Chạy xong gần nhất</th>
                </tr>
              </thead>
              <tbody>
                {data.workers.map((w) => (
                  <tr key={w.slug} data-testid={`monitor-worker-${w.slug}`}>
                    <td>
                      <code>{w.slug}</code>
                    </td>
                    <td>{w.name}</td>
                    <td data-testid={`monitor-worker-status-${w.slug}`}>
                      <StatusBadge status={w.status} disabled={w.disabled} />
                    </td>
                    <td>{w.running_confirmed}</td>
                    <td>{w.running_unconfirmed}</td>
                    <td>{w.queued}</td>
                    <td>{formatUtcAndVn(w.oldest_queued_at)}</td>
                    <td>{formatUtcAndVn(w.last_run_finished_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>

      <section className="section-block">
        <h2>Agent</h2>
        {data.agents.length === 0 ? (
          <p data-testid="monitor-agents-empty">Chưa có agent nào.</p>
        ) : (
          <TableWrap label="Bảng giám sát trạng thái agent">
            <table data-testid="monitor-agents-table">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Tên</th>
                  <th>Trạng thái</th>
                  <th>RUNNING (xác nhận)</th>
                  <th>RUNNING (chưa xác nhận)</th>
                  <th>QUEUED</th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.slug} data-testid={`monitor-agent-${a.slug}`}>
                    <td>
                      <code>{a.slug}</code>
                    </td>
                    <td>{a.name}</td>
                    <td data-testid={`monitor-agent-status-${a.slug}`}>
                      <StatusBadge status={a.status} disabled={a.disabled} />
                    </td>
                    <td>{a.running_confirmed}</td>
                    <td>{a.running_unconfirmed}</td>
                    <td>{a.queued}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>

      <section data-testid="monitor-status-legend">
        <h2>Chú giải trạng thái</h2>
        <ul className="stack-sm">
          {LIVE_STATUSES.map((status) => (
            <li key={status}>
              <StatusBadge status={status} disabled={false} /> — {LIVE_STATUS_META[status].description}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
