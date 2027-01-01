"use client";

import type { RunEvent, RunEventsResponse, RunToolApproval, RunToolApprovalsResponse } from "@aidevteam/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentCounters, formatUsdMicros, lastSeq, mergeEvents, parseStreamEvent } from "../../../lib/run-agent";
import { AgentTimeline } from "./agent-timeline";
import { ApprovalQueue } from "./approval-queue";

const POLL_MS = 5000;
const MAX_STREAM_ERRORS = 3;

/**
 * SDK-2a (ADR-013 §2.6): live view of an sdk_agent run. Uses the SSE stream (`/api/runs/:id/events/stream`, closes
 * every ~25 s and is reopened with after=<last seq>); after repeated stream errors, or without EventSource, it falls
 * back to polling `/api/runs/:id/events` every 5 s. Stops once the stream reports the run finished.
 * `variant="progress"` (RUN-PROGRESS-1) shows the milestones of a remote_coding run: such a run has no tool approvals
 * and reports no cost or turns here.
 */
export function AgentPanel({
  runId,
  variant = "agent",
  initialEvents,
  initialApprovals,
  canDecide,
  live,
  timezone,
}: {
  runId: string;
  variant?: "agent" | "progress";
  initialEvents: RunEvent[];
  initialApprovals: RunToolApproval[];
  canDecide: boolean;
  live: boolean;
  timezone?: string | null;
}) {
  const [events, setEvents] = useState<RunEvent[]>(initialEvents);
  const [approvals, setApprovals] = useState<RunToolApproval[]>(initialApprovals);
  const [mode, setMode] = useState<"sse" | "poll" | "done">(live ? "sse" : "done");
  const afterRef = useRef(lastSeq(initialEvents));
  const base = `/api/runs/${encodeURIComponent(runId)}`;
  const progress = variant === "progress";

  const addEvents = useCallback((incoming: RunEvent[]) => {
    if (incoming.length === 0) return;
    setEvents((prev) => {
      const next = mergeEvents(prev, incoming);
      afterRef.current = Math.max(afterRef.current, lastSeq(next));
      return next;
    });
  }, []);

  const reloadApprovals = useCallback(async () => {
    if (progress) return;
    const res = await fetch(`${base}/tool-approvals`, { credentials: "same-origin", cache: "no-store" }).catch(() => null);
    if (res?.ok) setApprovals(((await res.json()) as RunToolApprovalsResponse).items);
  }, [base, progress]);

  useEffect(() => {
    if (mode !== "sse") return;
    if (typeof EventSource === "undefined") {
      setMode("poll");
      return;
    }
    let source: EventSource | null = null;
    let errors = 0;
    let stopped = false;
    const open = () => {
      if (stopped) return;
      source = new EventSource(`${base}/events/stream?after=${afterRef.current}`, { withCredentials: true });
      source.addEventListener("run_event", (msg) => {
        const e = parseStreamEvent((msg as MessageEvent<string>).data);
        if (e) addEvents([e]);
        errors = 0;
      });
      source.addEventListener("approvals", () => {
        void reloadApprovals();
      });
      source.addEventListener("end", (msg) => {
        source?.close();
        let final = false;
        try {
          final = Boolean((JSON.parse((msg as MessageEvent<string>).data) as { final?: unknown }).final);
        } catch {
          /* ignore */
        }
        if (final) {
          stopped = true;
          setMode("done");
          void reloadApprovals();
        } else {
          open();
        }
      });
      source.onerror = () => {
        source?.close();
        errors += 1;
        if (errors >= MAX_STREAM_ERRORS) {
          stopped = true;
          setMode("poll");
        } else {
          setTimeout(open, 1000 * errors);
        }
      };
    };
    open();
    return () => {
      stopped = true;
      source?.close();
    };
  }, [mode, base, addEvents, reloadApprovals]);

  useEffect(() => {
    if (mode !== "poll") return;
    const timer = setInterval(async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const res = await fetch(`${base}/events?after=${afterRef.current}`, { credentials: "same-origin", cache: "no-store" }).catch(() => null);
      if (res?.ok) addEvents(((await res.json()) as RunEventsResponse).items);
      await reloadApprovals();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [mode, base, addEvents, reloadApprovals]);

  const counters = agentCounters(events);
  const title = progress ? "Tiến trình lượt chạy" : "Theo dõi agent";

  return (
    <section aria-label={title} className="card stack" data-testid="agent-panel">
      <div className="cluster-between">
        <h2>{title}</h2>
        <span className="text-xs muted" data-testid="agent-live-mode">
          {mode === "sse" ? "Đang cập nhật trực tiếp" : mode === "poll" ? "Tự tải lại mỗi 5 giây" : "Đã dừng cập nhật"}
        </span>
      </div>
      {progress ? (
        <AgentTimeline events={events} timezone={timezone} emptyText="Chưa có mốc nào." />
      ) : (
        <>
          <dl className="cluster">
            <dt>Chi phí luỹ kế</dt>
            <dd data-testid="agent-cost">{counters.costUsdMicros === null ? "—" : formatUsdMicros(counters.costUsdMicros)}</dd>
            <dt>Số lượt</dt>
            <dd data-testid="agent-turns">
              {counters.turn === null ? "—" : counters.maxTurns ? `${counters.turn} / ${counters.maxTurns}` : String(counters.turn)}
            </dd>
          </dl>
          <ApprovalQueue
            runId={runId}
            approvals={approvals}
            canDecide={canDecide}
            timezone={timezone}
            onDecided={(updated) => setApprovals((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))}
          />
          <h3>Dòng thời gian</h3>
          <AgentTimeline events={events} timezone={timezone} />
        </>
      )}
    </section>
  );
}
