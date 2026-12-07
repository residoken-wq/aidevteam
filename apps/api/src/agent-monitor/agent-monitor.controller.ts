import { Controller, Get, Req } from "@nestjs/common";
import type { AgentMonitorResponse } from "@aidevteam/contracts";
import type { Request } from "express";
import { getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { AgentMonitorService } from "./agent-monitor.service";

/**
 * P7-01: Read-only live status and heartbeat monitor for workers and agents.
 * Org is strictly derived from the caller session; no mutating routes exist.
 */
@Controller("agents/monitor")
export class AgentMonitorController {
  constructor(private readonly agentMonitorService: AgentMonitorService) {}

  @RequirePermission("agent:read")
  @Get()
  async get(@Req() req: Request): Promise<AgentMonitorResponse> {
    return this.agentMonitorService.getMonitor(getOrg(req).orgId);
  }
}
