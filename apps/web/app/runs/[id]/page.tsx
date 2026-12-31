import type { AssistedBriefResponse, Run, RunEventsResponse, RunPatchProposalsResponse, RunToolApprovalsResponse } from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { TOOL_APPROVAL_DECIDE_PERMISSION } from "../../../lib/run-agent";
import { canCancelRun, isValidRunId } from "../../../lib/runs";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { AgentPanel } from "./agent-panel";
import { AssistedRunPanel } from "./assisted-panel";
import { RunDetail } from "./run-detail";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidRunId(id)) notFound();

  const me = await apiGet<Me>("/auth/me");
  if (!can(me, "run:read")) {
    return (
      <div>
        <p role="status">Bạn chưa có quyền xem lượt chạy này.</p>
      </div>
    );
  }

  const [run, proposalsRes, eventsRes] = await Promise.all([
    apiGet<Run>(`/runs/${id}`),
    apiGet<RunPatchProposalsResponse>(`/runs/${id}/patch-proposals`).catch(() => null),
    apiGet<RunEventsResponse>(`/runs/${id}/events?after=0&limit=500`).catch(() => null),
  ]);
  if (!run) notFound();

  const canCancel = canCancelRun(run.status, can(me, "dispatch:execute"));

  // SDK-2a: agent timeline of sdk_agent runs. RUN-PROGRESS-1: milestones of remote_coding runs; hidden for finished runs
  // that have none (they ran before milestones existed).
  const live = run.status === "QUEUED" || run.status === "RUNNING";
  let agent = null;
  if (eventsRes?.workerType === "sdk_agent") {
    const approvalsRes = await apiGet<RunToolApprovalsResponse>(`/runs/${id}/tool-approvals`).catch(() => null);
    agent = (
      <AgentPanel
        runId={run.id}
        initialEvents={eventsRes.items}
        initialApprovals={approvalsRes?.items ?? []}
        canDecide={can(me, TOOL_APPROVAL_DECIDE_PERMISSION)}
        live={live}
        timezone={me?.activeOrg?.timezone}
      />
    );
  } else if (eventsRes?.workerType === "remote_coding" && (live || eventsRes.items.length > 0)) {
    agent = (
      <AgentPanel
        runId={run.id}
        variant="progress"
        initialEvents={eventsRes.items}
        initialApprovals={[]}
        canDecide={false}
        live={live}
        timezone={me?.activeOrg?.timezone}
      />
    );
  }

  let assistedPanel = null;
  if (run.executionMode === "assisted") {
    const brief = await apiGet<AssistedBriefResponse>(`/runs/${id}/assisted-brief`).catch(() => null);
    assistedPanel = (
      <AssistedRunPanel
        run={run}
        brief={brief}
        canLinkPr={can(me, "dispatch:execute")}
      />
    );
  }

  return (
    <RunDetail
      run={run}
      canCancel={canCancel}
      patchProposals={proposalsRes?.items ?? []}
      agent={agent}
      assisted={assistedPanel}
    />
  );
}
