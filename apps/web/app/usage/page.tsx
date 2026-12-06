import {
  getCurrentHoChiMinhMonth,
  resolveUsageMonth,
  type UsageAnalyticsResponse,
} from "@aidevteam/contracts";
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
  const currentMonth = getCurrentHoChiMinhMonth();
  const resolved = resolveUsageMonth(rawMonth);

  const me = await apiGet<Me>("/auth/me");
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
            : "Tháng nằm ngoài phạm vi 24 tháng gần nhất theo giờ Asia/Ho_Chi_Minh."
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
