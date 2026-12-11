import type {
  Dashboard,
  OwnerInboxResponse,
  PendingReleasesResponse,
} from "@aidevteam/contracts";
import { apiGet, can, type Me } from "../../lib/server-api";
import { DashboardView } from "./dashboard-view";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const me = await apiGet<Me>("/auth/me");
  const [data, ownerInbox, pendingReleases] = await Promise.all([
    apiGet<Dashboard>("/dashboard"),
    apiGet<OwnerInboxResponse>("/owner-inbox"),
    can(me, "approval:read")
      ? apiGet<PendingReleasesResponse>("/approvals/pending-releases")
      : Promise.resolve(null),
  ]);

  return (
    <DashboardView
      me={me}
      data={data}
      ownerInbox={ownerInbox}
      pendingReleases={pendingReleases}
    />
  );
}
