import { BadRequestException, Controller, Get, Query, Req } from "@nestjs/common";
import { RUN_METRICS_WINDOWS, type RunMetricsResponse, type RunMetricsWindow } from "@aidevteam/contracts";
import type { Request } from "express";
import { getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { RunMetricsService } from "./run-metrics.service";

/**
 * P7-02: Read-only execution metrics, backlog, stuck runs, and display-only alert evaluation.
 * Org is strictly derived from the caller session; no mutating routes exist.
 */
@Controller("metrics/runs")
export class RunMetricsController {
  constructor(private readonly runMetricsService: RunMetricsService) {}

  @RequirePermission("dashboard:read")
  @Get()
  async get(@Req() req: Request, @Query("window") windowParam?: unknown): Promise<RunMetricsResponse> {
    let window: RunMetricsWindow = "24h";
    if (windowParam !== undefined) {
      if (typeof windowParam !== "string" || !(RUN_METRICS_WINDOWS as readonly string[]).includes(windowParam)) {
        throw new BadRequestException({ statusCode: 400, message: "invalid_window" });
      }
      window = windowParam as RunMetricsWindow;
    }
    return this.runMetricsService.getRunMetrics(getOrg(req).orgId, window);
  }
}
