import { Controller, Get, Query, Req, UnprocessableEntityException } from "@nestjs/common";
import {
  ReleaseCalendarQuerySchema,
  resolveReleaseCalendarMonth,
  type ReleaseCalendarResponse,
} from "@aidevteam/contracts";
import type { Request } from "express";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { parseOr422 } from "../validation";
import { ReleaseCalendarService } from "./release-calendar.service";

/**
 * Read-only release and approval calendar (P7-05, O-07).
 */
@Controller("releases")
export class ReleaseCalendarController {
  constructor(private readonly service: ReleaseCalendarService) {}

  @RequirePermission("approval:read")
  @Get("calendar")
  async getCalendar(@Req() req: Request, @Query() query: unknown): Promise<ReleaseCalendarResponse> {
    const q = parseOr422(ReleaseCalendarQuerySchema, query);
    const org = getOrg(req);
    const auth = getAuth(req);
    const { timezone, now } = await this.service.getOrgTimezoneAndNow(org.orgId);
    const resolved = resolveReleaseCalendarMonth(q.month, now, timezone);
    if (!resolved.ok) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: resolved.code,
        issues: [{ path: "month", message: resolved.message }],
      });
    }

    return this.service.getCalendar({
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      month: resolved.month,
      timezone,
      rangeUtc: resolved.rangeUtc,
      startTimestampLocal: resolved.startTimestampLocal,
      projectSlug: q.project,
    });
  }
}
