import { BadRequestException, Controller, Get, Query, Req } from "@nestjs/common";
import {
  resolveUsageMonth,
  UsageQuerySchema,
  type UsageAnalyticsResponse,
} from "@aidevteam/contracts";
import type { Request } from "express";
import { getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { UsageAnalyticsService } from "./usage-analytics.service";

/**
 * Read-only usage & estimated cost analytics endpoint (P7-03).
 * Protected by provider_account:read (stricter than dashboard:read because cost metrics are sensitive).
 */
@Controller("usage")
export class UsageAnalyticsController {
  constructor(private readonly usageService: UsageAnalyticsService) {}

  @RequirePermission("provider_account:read")
  @Get()
  async get(@Req() req: Request, @Query() query: unknown): Promise<UsageAnalyticsResponse> {
    const parsedQuery = UsageQuerySchema.safeParse(query);
    if (!parsedQuery.success) {
      throw new BadRequestException({
        statusCode: 400,
        message: "invalid_usage_query",
        issues: parsedQuery.error.issues.map((i) => ({
          path: i.path.map(String).join("."),
          message: i.message,
        })),
      });
    }

    const orgId = getOrg(req).orgId;
    const { timezone, now } = await this.usageService.getOrgTimezoneAndNow(orgId);
    const resolved = resolveUsageMonth(parsedQuery.data.month, now, timezone);
    if (!resolved.ok) {
      throw new BadRequestException({
        statusCode: 400,
        message: resolved.code,
        issues: [{ path: "month", message: resolved.message }],
      });
    }

    return this.usageService.getMonthlyUsage({
      orgId,
      month: resolved.month,
      timezone,
      rangeUtc: resolved.rangeUtc,
      startTimestampLocal: resolved.startTimestampLocal,
    });
  }
}
