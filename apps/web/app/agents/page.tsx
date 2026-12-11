import type { Agent, ProviderAccount } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { EmptyState, TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { MobileCardList } from "../components/responsive-list";
import { AgentRowActions, CreateAgentForm } from "./forms";

export const dynamic = "force-dynamic";

export default async function AgentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Agent[] }>(`/agents?archived=${showArchived ? "true" : "false"}&limit=100`);
  const canWrite = can(me, "agent:write");
  const accounts = canWrite
    ? ((await apiGet<{ items: ProviderAccount[] }>("/provider-accounts?limit=100"))?.items ?? [])
        .filter((a) => a.licenseStatus === "approved" && !a.archivedAt)
        .map((a) => a.slug)
    : [];
  const activeAgents = (data?.items ?? []).filter((a) => !a.archivedAt).map((a) => a.slug);

  return (
    <PageWithCreate
      breadcrumbs={[{ label: "Tổng quan", href: "/dashboard" }, { label: "Agent" }]}
      title={`Agent${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý cấu hình agent, phân cấp báo cáo và tài khoản provider."
      createForm={
        data !== null && canWrite ? (
          <CreateAgentForm accounts={accounts} managers={activeAgents} />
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
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem agent trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <EmptyState
              testId="empty-agents"
              title="Chưa có agent nào."
              description={
                canWrite
                  ? "Tạo agent mới bằng biểu mẫu ở trên để phân công và thực thi task."
                  : "Chưa có agent nào trong tổ chức này."
              }
            />
          ) : (
            <>
              <TableWrap label="Danh sách agent" desktopOnly>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Chức danh</th>
                      <th>Model</th>
                      <th>Tài khoản provider</th>
                      <th>Báo cáo cho</th>
                      <th className="num">Đang làm</th>
                      <th>Năng lực</th>
                      <th>Trạng thái</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((a) => (
                      <tr key={a.slug} data-testid={`agent-${a.slug}`}>
                        <td>{a.slug}</td>
                        <td>{a.name}</td>
                        <td>{a.title ?? "—"}</td>
                        <td>{a.model ? <code>{a.model}</code> : "—"}</td>
                        <td>{a.providerAccountSlug ?? "—"}</td>
                        <td>{a.reportsToSlug ?? "—"}</td>
                        <td className="num">Đang làm {a.activeTaskCount} / {a.maxActiveTasks}</td>
                        <td>{a.capabilities && a.capabilities.length > 0 ? a.capabilities.join(", ") : "—"}</td>
                        <td>{a.archivedAt ? "Đã lưu trữ" : a.enabled ? "Đang bật" : "Đã tắt"}</td>
                        {canWrite ? (
                          <td>
                            {a.archivedAt ? null : (
                              <AgentRowActions slug={a.slug} name={a.name} enabled={a.enabled} reportsTo={a.reportsToSlug} managers={activeAgents.filter((s) => s !== a.slug)} />
                            )}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <MobileCardList
                ariaLabel="Danh sách agent"
                testId="agents-mobile-list"
                items={data.items.map((a) => ({
                  key: a.slug,
                  testId: `agent-${a.slug}-card`,
                  title: `${a.name} (${a.slug})`,
                  badge: (
                    <span className={a.archivedAt ? "badge badge-neutral" : a.enabled ? "badge badge-success" : "badge badge-warning"}>
                      {a.archivedAt ? "Đã lưu trữ" : a.enabled ? "Đang bật" : "Đã tắt"}
                    </span>
                  ),
                  fields: [
                    { label: "Chức danh", value: a.title ?? "—" },
                    { label: "Đang làm", value: `${a.activeTaskCount} / ${a.maxActiveTasks}` },
                    { label: "Provider", value: a.providerAccountSlug ?? "—" },
                  ],
                  details: [
                    { label: "Model", value: a.model ? <code>{a.model}</code> : "—" },
                    { label: "Báo cáo cho", value: a.reportsToSlug ?? "—" },
                    { label: "Năng lực", value: a.capabilities && a.capabilities.length > 0 ? a.capabilities.join(", ") : "—" },
                  ],
                  actions:
                    canWrite && !a.archivedAt ? (
                      <AgentRowActions
                        slug={a.slug}
                        name={a.name}
                        enabled={a.enabled}
                        reportsTo={a.reportsToSlug}
                        managers={activeAgents.filter((s) => s !== a.slug)}
                      />
                    ) : undefined,
                }))}
              />
            </>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
