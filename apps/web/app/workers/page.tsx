import type { AgentMonitorResponse, Project, Worker } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { EmptyState } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { CreateWorkerForm } from "./forms";
import { WorkersTable } from "./workers-table";

export const dynamic = "force-dynamic";

export default async function WorkersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Worker[] }>(`/workers?archived=${showArchived ? "true" : "false"}`);
  const canWrite = can(me, "worker:write");
  const canReadMonitor = can(me, "agent:read");
  const monitor = data !== null && canReadMonitor ? await apiGet<AgentMonitorResponse>("/agents/monitor") : null;
  const projects = canWrite ? ((await apiGet<{ items: Project[] }>("/projects?limit=100"))?.items ?? []) : [];
  const projectSlugs = projects.map((p) => p.slug);

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Worker" }]}
      title={`Worker${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý worker mock và worker từ xa (remote_coding)."
      createForm={
        data !== null && canWrite ? <CreateWorkerForm projects={projectSlugs} /> : undefined
      }
      actions={
        showArchived ? (
          <Link href="/workers" className="btn btn-secondary btn-sm">
            Ẩn mục đã lưu trữ
          </Link>
        ) : (
          <Link href="/workers?archived=true" className="btn btn-secondary btn-sm">
            Hiện cả mục đã lưu trữ
          </Link>
        )
      }
    >
      <p className="muted">
        Worker là nơi chạy việc: <code>mock</code> chạy giả để thử, <code>remote_coding</code> là agent code thật trên VPS runner; gắn worker vào dự án để giao task.
      </p>
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem worker trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <EmptyState
              testId="empty-workers"
              title="Chưa có worker nào."
              description={
                canWrite
                  ? "Đăng ký worker ở biểu mẫu phía trên để chạy thử luồng dispatch task."
                  : "Chưa có worker nào trong tổ chức này."
              }
            />
          ) : (
              <WorkersTable
                workers={data.items}
                tableLabel="Danh sách worker"
                projectColumnHeader="Dự án"
                projectFallback="—"
                monitor={canReadMonitor ? monitor : null}
                canWrite={canWrite}
                responsive
              />
          )}
        </>
      )}
    </PageWithCreate>
  );
}
