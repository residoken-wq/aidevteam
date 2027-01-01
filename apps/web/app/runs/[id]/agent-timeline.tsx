import type { RunEvent } from "@aidevteam/contracts";
import { formatDateTime } from "../../../lib/datetime";
import { eventLabel, eventPreview } from "../../../lib/run-agent";

/** SDK-2a: timeline of redacted agent events (text only, newest last). */
export function AgentTimeline({
  events,
  timezone,
  emptyText = "Chưa có sự kiện nào từ agent.",
}: {
  events: readonly RunEvent[];
  timezone?: string | null;
  emptyText?: string;
}) {
  if (events.length === 0) {
    return (
      <p className="muted" data-testid="agent-timeline-empty">
        {emptyText}
      </p>
    );
  }
  return (
    <ol className="stack-sm" data-testid="agent-timeline">
      {events.map((e) => (
        <li key={e.seq} className="card-subtle" data-testid="agent-event" data-kind={e.kind}>
          <div className="cluster-between text-xs muted">
            <span>
              #{e.seq} · {eventLabel(e)}
              {e.truncated ? " · đã cắt bớt" : ""}
            </span>
            <span>{formatDateTime(e.createdAt, timezone)}</span>
          </div>
          <p className="pre-wrap text-sm">{eventPreview(e)}</p>
        </li>
      ))}
    </ol>
  );
}
