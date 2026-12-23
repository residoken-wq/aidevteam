import type { RunMetricsResponse, RunMetricsWindow } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, type Me } from "../../lib/server-api";
import { RunMetricsView } from "./metrics-view";

export const dynamic = "force-dynamic";

export default async function RunMetricsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rawWindow = (await searchParams).window;
  const window: RunMetricsWindow = rawWindow === "7d" ? "7d" : "24h";

  const [me, data] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<RunMetricsResponse>(`/metrics/runs?window=${window}`),
  ]);

  return (
    <div>
      <p>
        <Link href="/">← Trang chủ</Link> · <Link href="/dashboard">Tổng quan</Link> ·{" "}
        <Link href="/runs">Lượt chạy</Link> · <Link href="/agents/monitor">Giám sát agent &amp; worker</Link>
      </p>
      <h1>Số liệu thực thi Run {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem số liệu thực thi trong tổ chức này.</p>
      ) : (
        <RunMetricsView data={data} timezone={me?.activeOrg?.timezone} />
      )}
    </div>
  );
}
