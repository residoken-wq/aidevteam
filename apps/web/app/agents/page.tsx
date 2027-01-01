import type { Agent, AgentConfigVersionListResponse, AgentModelsResponse, ProviderAccount } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { GuidedEmptyState } from "../../lib/empty-state";
import { TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { AgentModelCell, AgentRowActions, CreateAgentForm } from "./forms";
import { AgentVersionHistory } from "./version-history";

export const dynamic = "force-dynamic";

export default async function AgentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const showArchived = sp.archived === "true";
  const requestedHistory = typeof sp.history === "string" ? sp.history : null;
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Agent[] }>(`/agents?archived=${showArchived ? "true" : "false"}&limit=100`);
  const canWrite = can(me, "agent:write");
  const canReadProviderAccounts = can(me, "provider_account:read");
  const models = data !== null ? await apiGet<AgentModelsResponse>("/agent-models") : null;
  const allAccounts =
    data !== null && (canWrite || canReadProviderAccounts)
      ? ((await apiGet<{ items: ProviderAccount[] }>("/provider-accounts?limit=100"))?.items ?? [])
      : [];
  const accountProviderBySlug = Object.fromEntries(allAccounts.map((a) => [a.slug, a.provider]));
  const accounts = canWrite
    ? allAccounts
        .filter((a) => a.licenseStatus === "approved" && !a.archivedAt)
        .map((a) => ({ slug: a.slug, provider: a.provider }))
    : [];
  const activeAgents = (data?.items ?? []).filter((a) => !a.archivedAt).map((a) => a.slug);
  const agentOptions = (data?.items ?? []).map((a) => ({ slug: a.slug, name: a.name }));
  const initialHistorySlug =
    requestedHistory && agentOptions.some((a) => a.slug === requestedHistory)
      ? requestedHistory
      : (agentOptions[0]?.slug ?? null);
  const initialVersionsRes =
    data !== null && initialHistorySlug
      ? await apiGet<AgentConfigVersionListResponse>(
          `/agents/${encodeURIComponent(initialHistorySlug)}/versions?limit=50`,
        ).catch(() => null)
      : null;

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Agent" }]}
      title={`Agent${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý cấu hình agent, phân cấp báo cáo và tài khoản provider."
      createForm={
        data !== null && canWrite ? (
          <div id="create-agent-form">
            <CreateAgentForm accounts={accounts} managers={activeAgents} models={models} />
          </div>
        ) : undefined
      }
      actions={
        <>
          <Link href="/agents/chart" className="btn btn-secondary btn-sm">
            Sơ đồ tổ chức
          </Link>
          <Link href="/agents/monitor" className="btn btn-secondary btn-sm">
            Giám sát trạng thái
          </Link>
          {showArchived ? (
            <Link href="/agents" className="btn btn-secondary btn-sm">
              Ẩn mục đã lưu trữ
            </Link>
          ) : (
            <Link href="/agents?archived=true" className="btn btn-secondary btn-sm">
              Hiện cả mục đã lưu trữ
            </Link>
          )}
        </>
      }
    >
      <p className="muted">
        Agent là vai trò AI (ví dụ dev, reviewer) với năng lực và tài khoản provider dùng để chạy.
      </p>
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem agent trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <GuidedEmptyState
              testId="empty-agents"
              title="Chưa có agent nào."
              description="Tạo agent mới bằng biểu mẫu ở trên để phân công và thực thi task."
              readonlyDescription="Chưa có agent nào trong tổ chức này."
              actionHref="#create-agent-form"
              actionLabel="Tạo agent đầu tiên"
              canAction={canWrite}
            />
          ) : (
              <TableWrap label="Danh sách agent" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Chức danh</th>
                      <th className="col-secondary">Model</th>
                      <th>Tài khoản provider</th>
                      <th className="col-secondary">Báo cáo cho</th>
                      <th className="num">Đang làm</th>
                      <th className="col-secondary">Năng lực</th>
                      <th>Trạng thái</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((a) => {
                      const accountProvider = a.providerAccountSlug ? (accountProviderBySlug[a.providerAccountSlug] ?? null) : null;
                      return (
                        <tr key={a.slug} data-testid={`agent-${a.slug}`}>
                          <td data-label="Mã">{a.slug}</td>
                          <td data-label="Tên">{a.name}</td>
                          <td data-label="Chức danh">{a.title ?? "—"}</td>
                          <td data-label="Model" className="col-secondary"><AgentModelCell model={a.model} models={models} provider={accountProvider} /></td>
                          <td data-label="Tài khoản provider">{a.providerAccountSlug ?? "—"}</td>
                          <td data-label="Báo cáo cho" className="col-secondary">{a.reportsToSlug ?? "—"}</td>
                          <td data-label="Đang làm" className="num">Đang làm {a.activeTaskCount} / {a.maxActiveTasks}</td>
                          <td data-label="Năng lực" className="col-secondary">{a.capabilities && a.capabilities.length > 0 ? a.capabilities.join(", ") : "—"}</td>
                          <td data-label="Trạng thái">{a.archivedAt ? "Đã lưu trữ" : a.enabled ? "Đang bật" : "Đã tắt"}</td>
                          {canWrite ? (
                            <td data-label="Thao tác">
                              {a.archivedAt ? null : (
                                <AgentRowActions slug={a.slug} name={a.name} enabled={a.enabled} reportsTo={a.reportsToSlug} managers={activeAgents.filter((s) => s !== a.slug)} model={a.model} models={models} provider={accountProvider} />
                              )}
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
          )}
          <AgentVersionHistory
            agents={agentOptions}
            initialSlug={initialHistorySlug}
            initialVersions={initialVersionsRes?.items ?? []}
            timezone={me?.activeOrg?.timezone}
          />
        </>
      )}
    </PageWithCreate>
  );
}
