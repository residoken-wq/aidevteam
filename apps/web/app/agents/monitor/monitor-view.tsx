"use client";

import type { AgentMonitorResponse, LiveStatus } from "@aidevteam/contracts";
import { LIVE_STATUSES } from "@aidevteam/contracts";
import { useEffect, useState } from "react";

const POLL_INTERVAL_MS = 15_000;

export const LIVE_STATUS_META: Record<
  LiveStatus,
  { label: string; description: string; background: string; color: string; border: string }
> = {
  running: {
    label: "Đang chạy (running)",
    description: "Có ít nhất 1 run RUNNING với lease còn hạn và worker process có heartbeat mới.",
    background: "#dafbe1",
    color: "#116329",
    border: "#4ac26b",
  },
  unknown: {
    label: "Không xác định (unknown)",
    description: "Run ghi RUNNING nhưng không xác nhận được heartbeat/lease; có thể process đã chết.",
    background: "#fff8c5",
    color: "#7d4e00",
    border: "#d4a72c",
  },
  queued: {
    label: "Đang chờ (queued)",
    description: "Có run QUEUED và đang có worker process hoạt động để nhận việc.",
    background: "#ddf4ff",
    color: "#0550ae",
    border: "#54aeff",
  },
  offline: {
    label: "Ngoại tuyến (offline)",
    description: "Không có worker process nào đang gửi heartbeat (số instance hoạt động = 0).",
    background: "#ffebe9",
    color: "#a40e26",
    border: "#ff8182",
  },
  idle: {
    label: "Rảnh (idle)",
    description: "Có worker process đang hoạt động nhưng không có run QUEUED/RUNNING.",
    background: "#f6f8fa",
    color: "#24292f",
    border: "#d0d7de",
  },
  disabled: {
    label: "Đã tắt (disabled)",
    description: "Worker/agent đã tắt hoặc đã lưu trữ và không còn run hoạt động.",
    background: "#eaeef2",
    color: "#57606a",
    border: "#afb8c1",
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
    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", flexWrap: "wrap" }}>
      <span
        data-status={status}
        style={{
          display: "inline-block",
          padding: "0.125rem 0.5rem",
          borderRadius: "999px",
          fontSize: "0.85rem",
          fontWeight: 600,
          backgroundColor: meta.background,
          color: meta.color,
          border: `1px solid ${meta.border}`,
        }}
      >
        {meta.label}
      </span>
      {disabled && status !== "disabled" ? (
        <span
          style={{
            display: "inline-block",
            padding: "0.125rem 0.45rem",
            borderRadius: "999px",
            fontSize: "0.75rem",
            backgroundColor: "#eaeef2",
            color: "#57606a",
            border: "1px solid #afb8c1",
          }}
        >
          Đã tắt/lưu trữ
        </span>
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
    <div>
      {data.live_instance_count === 0 ? (
        <div
          role="status"
          data-testid="monitor-offline-banner"
          style={{
            padding: "0.75rem 1rem",
            marginBottom: "1rem",
            borderRadius: "6px",
            backgroundColor: "#ffebe9",
            color: "#a40e26",
            border: "1px solid #ff8182",
            fontWeight: 600,
          }}
        >
          Không có worker process nào đang chạy. Run sẽ không được xử lý.
        </div>
      ) : null}

      <p data-testid="monitor-updated-at">
        Cập nhật lúc {formatUtcAndVn(data.generated_at)} · Tự tải lại mỗi 15 giây khi tab hiển thị.
      </p>
      <p data-testid="monitor-instance-summary">
        Worker process đang hoạt động: <strong>{data.live_instance_count}</strong> · Ngưỡng heartbeat cũ:{" "}
        <code>{data.stale_ms} ms</code>
      </p>

      <section style={{ marginBottom: "1.5rem" }}>
        <h2>Worker</h2>
        {data.workers.length === 0 ? (
          <p data-testid="monitor-workers-empty">Chưa có worker nào.</p>
        ) : (
          <table data-testid="monitor-workers-table" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #d0d7de", textAlign: "left" }}>
                <th style={{ padding: "0.5rem" }}>Mã</th>
                <th style={{ padding: "0.5rem" }}>Tên</th>
                <th style={{ padding: "0.5rem" }}>Trạng thái</th>
                <th style={{ padding: "0.5rem" }}>RUNNING (xác nhận)</th>
                <th style={{ padding: "0.5rem" }}>RUNNING (chưa xác nhận)</th>
                <th style={{ padding: "0.5rem" }}>QUEUED</th>
                <th style={{ padding: "0.5rem" }}>QUEUED lâu nhất</th>
                <th style={{ padding: "0.5rem" }}>Chạy xong gần nhất</th>
              </tr>
            </thead>
            <tbody>
              {data.workers.map((w) => (
                <tr key={w.slug} data-testid={`monitor-worker-${w.slug}`} style={{ borderBottom: "1px solid #eee" }}>
                  <td style={{ padding: "0.5rem" }}>
                    <code>{w.slug}</code>
                  </td>
                  <td style={{ padding: "0.5rem" }}>{w.name}</td>
                  <td style={{ padding: "0.5rem" }} data-testid={`monitor-worker-status-${w.slug}`}>
                    <StatusBadge status={w.status} disabled={w.disabled} />
                  </td>
                  <td style={{ padding: "0.5rem" }}>{w.running_confirmed}</td>
                  <td style={{ padding: "0.5rem" }}>{w.running_unconfirmed}</td>
                  <td style={{ padding: "0.5rem" }}>{w.queued}</td>
                  <td style={{ padding: "0.5rem" }}>{formatUtcAndVn(w.oldest_queued_at)}</td>
                  <td style={{ padding: "0.5rem" }}>{formatUtcAndVn(w.last_run_finished_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section style={{ marginBottom: "1.5rem" }}>
        <h2>Agent</h2>
        {data.agents.length === 0 ? (
          <p data-testid="monitor-agents-empty">Chưa có agent nào.</p>
        ) : (
          <table data-testid="monitor-agents-table" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #d0d7de", textAlign: "left" }}>
                <th style={{ padding: "0.5rem" }}>Mã</th>
                <th style={{ padding: "0.5rem" }}>Tên</th>
                <th style={{ padding: "0.5rem" }}>Trạng thái</th>
                <th style={{ padding: "0.5rem" }}>RUNNING (xác nhận)</th>
                <th style={{ padding: "0.5rem" }}>RUNNING (chưa xác nhận)</th>
                <th style={{ padding: "0.5rem" }}>QUEUED</th>
              </tr>
            </thead>
            <tbody>
              {data.agents.map((a) => (
                <tr key={a.slug} data-testid={`monitor-agent-${a.slug}`} style={{ borderBottom: "1px solid #eee" }}>
                  <td style={{ padding: "0.5rem" }}>
                    <code>{a.slug}</code>
                  </td>
                  <td style={{ padding: "0.5rem" }}>{a.name}</td>
                  <td style={{ padding: "0.5rem" }} data-testid={`monitor-agent-status-${a.slug}`}>
                    <StatusBadge status={a.status} disabled={a.disabled} />
                  </td>
                  <td style={{ padding: "0.5rem" }}>{a.running_confirmed}</td>
                  <td style={{ padding: "0.5rem" }}>{a.running_unconfirmed}</td>
                  <td style={{ padding: "0.5rem" }}>{a.queued}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section data-testid="monitor-status-legend">
        <h2>Chú giải trạng thái</h2>
        <ul>
          {LIVE_STATUSES.map((status) => (
            <li key={status} style={{ marginBottom: "0.35rem" }}>
              <StatusBadge status={status} disabled={false} /> — {LIVE_STATUS_META[status].description}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
