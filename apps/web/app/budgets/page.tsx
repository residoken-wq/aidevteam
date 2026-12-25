import type { OrgBudgetsResponse } from "@aidevteam/contracts";
import { resolveOrgTimezone } from "../../lib/datetime";
import { homeCrumb } from "../../lib/nav";
import { apiGet, type Me } from "../../lib/server-api";
import { BudgetsView } from "./budgets-view";

export const dynamic = "force-dynamic";

export default async function BudgetsPage() {
  const [me, data] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<OrgBudgetsResponse>("/budgets"),
  ]);

  const timezone = resolveOrgTimezone(data?.timezone ?? me?.activeOrg?.timezone);

  return (
    <BudgetsView
      data={data}
      orgSlug={me?.activeOrg?.slug ?? null}
      timezone={timezone}
      breadcrumbs={[...homeCrumb(me), { label: "Ngân sách" }]}
    />
  );
}
