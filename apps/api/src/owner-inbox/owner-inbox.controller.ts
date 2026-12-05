import { Controller, Get, Req } from "@nestjs/common";
import type { OwnerInboxResponse } from "@aidevteam/contracts";
import type { Request } from "express";
import { getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { OwnerInboxService } from "./owner-inbox.service";

/**
 * OPS-05: Read-only Owner Inbox endpoint.
 * Org is strictly derived from the caller session; no mutating routes exist.
 */
@Controller("owner-inbox")
export class OwnerInboxController {
  constructor(private readonly ownerInboxService: OwnerInboxService) {}

  @RequirePermission("approval:read")
  @Get()
  async get(@Req() req: Request): Promise<OwnerInboxResponse> {
    const org = getOrg(req);
    return this.ownerInboxService.getInbox(org.orgId);
  }
}
