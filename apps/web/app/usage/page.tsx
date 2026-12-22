import {
  getCurrentMonthInTimezone,
  resolveUsageMonth,
  type UsageAnalyticsResponse,
} from "@aidevteam/contracts";
import { resolveOrgTimezone } from "../../lib/datetime";
import { apiGet, type Me } from "../../lib/server-api";
import { UsageView } from "./usage-view";

export const dynamic = "force-dynamic";

export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const rawMonth = typeof sp.month === "string" ? sp.month : undefined;

  const me = await apiGet<Me>("/auth/me");
  const orgTimezone = resolveOrgTimezone(me?.activeOrg?.timezone);
  const currentMonth = getCurrentMonthInTimezone(orgTimezone);
  const resolved = resolveUsageMonth(rawMonth, new Date(), orgTimezone);
  if (!resolved.ok) {
    return (
      <UsageView
        data={null}
        month={currentMonth}
        currentMonth={currentMonth}
        orgSlug={me?.activeOrg?.slug ?? null}
        invalidMonthError={
          resolved.code === "invalid_month_format"
            ? "Định dạng tháng không hợp lệ (cần YYYY-MM)."
            : "Tháng nằm ngoài phạm vi 24 tháng gần nhất theo múi giờ của tổ chức."
        }
      />
    );
  }

  const query = rawMonth ? `?month=${encodeURIComponent(resolved.month)}` : "";
  const data = await apiGet<UsageAnalyticsResponse>(`/usage${query}`);

  return (
    <UsageView
      data={data}
      month={resolved.month}
      currentMonth={currentMonth}
      orgSlug={me?.activeOrg?.slug ?? null}
    />
  );
}
