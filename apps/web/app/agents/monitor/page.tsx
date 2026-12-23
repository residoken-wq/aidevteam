import type { AgentMonitorResponse } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, type Me } from "../../../lib/server-api";
import { AgentMonitorView } from "./monitor-view";

export const dynamic = "force-dynamic";

export default async function AgentMonitorPage() {
  const [me, data] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<AgentMonitorResponse>("/agents/monitor"),
  ]);

  return (
    <div>
      <p>
        <Link href="/">← Trang chủ</Link> · <Link href="/agents">Danh sách agent</Link> ·{" "}
        <Link href="/workers">Worker</Link> · <Link href="/runs">Lượt chạy</Link>
      </p>
      <h1>Giám sát trạng thái Agent &amp; Worker {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem giám sát agent trong tổ chức này.</p>
      ) : (
        <AgentMonitorView initialData={data} timezone={me?.activeOrg?.timezone} />
      )}
    </div>
  );
}
