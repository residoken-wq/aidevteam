import { Controller, Get, Inject } from "@nestjs/common";
import type { AgentModelsResponse } from "@aidevteam/contracts";
import type { AppConfig } from "../config";
import { resolveCodingModels } from "../model-config";
import { RequirePermission } from "../rbac/decorators";
import { APP_CONFIG } from "../tokens";

/** AGT-1: the models an agent may be configured with, for the agent form. Read-only; same RBAC as reading agents. */
@Controller("agent-models")
export class AgentModelsController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @RequirePermission("agent:read")
  @Get()
  list(): AgentModelsResponse {
    const models = resolveCodingModels(this.config.codingModels);
    return { provider: models.provider, models: [...models.allowlist], defaultModel: models.defaultModel };
  }
}
