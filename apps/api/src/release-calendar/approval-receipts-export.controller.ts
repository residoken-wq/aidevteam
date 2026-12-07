import { Controller, Get, Query, Req, Res, UnprocessableEntityException } from "@nestjs/common";
import {
  ApprovalReceiptsExportQuerySchema,
  resolveTimeRange,
} from "@aidevteam/contracts";
import type { Request, Response } from "express";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { parseOr422 } from "../validation";
import { ReleaseCalendarService } from "./release-calendar.service";

/**
 * Read-only archival export of immutable release approval receipts (P7-05, O-07).
 * Restricted to audit:read (org_admin only) because exports cover all receipts of the org.
 */
@Controller("approvals/receipts")
export class ApprovalReceiptsExportController {
  constructor(private readonly service: ReleaseCalendarService) {}

  @RequirePermission("audit:read")
  @Get("export")
  async exportReceipts(
    @Req() req: Request,
    @Query() query: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const q = parseOr422(ApprovalReceiptsExportQuerySchema, query);
    const range = resolveTimeRange({ from: q.from, to: q.to });
    if (!range.ok || !range.from || !range.to) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: [
          {
            path: !range.ok ? range.path : "from",
            message: !range.ok ? range.message : "from and to are required",
          },
        ],
      });
    }

    const org = getOrg(req);
    const auth = getAuth(req);
    const exported = await this.service.exportApprovalReceipts({
      orgId: org.orgId,
      orgSlug: org.orgSlug,
      actorUserId: auth.userId,
      actorGithubUserId: auth.githubUserId,
      format: q.format,
      from: range.from,
      to: range.to,
      projectSlug: q.project,
    });

    res.setHeader("Content-Type", exported.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(exported.body);
  }
}
