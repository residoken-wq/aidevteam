import { Controller, Get, Inject } from "@nestjs/common";
import type { AgentModelsByProviderItem, AgentModelsResponse } from "@aidevteam/contracts";
import type { AppConfig } from "../config";
import { resolveCodingModels, resolveGeminiModels } from "../model-config";
import { RequirePermission } from "../rbac/decorators";
import { APP_CONFIG } from "../tokens";

/** AGT-1 / GEM-6: the models an agent may be configured with, for the agent form. Read-only; same RBAC as reading agents. */
@Controller("agent-models")
export class AgentModelsController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @RequirePermission("agent:read")
  @Get()
  list(): AgentModelsResponse {
    const anthropic = resolveCodingModels(this.config.codingModels);
    const byProvider: AgentModelsByProviderItem[] = [
      {
        provider: anthropic.provider,
        models: [...anthropic.allowlist],
        defaultModel: anthropic.defaultModel,
      },
    ];
    if (this.config.geminiCoding?.enabled) {
      const gemini = resolveGeminiModels(this.config.geminiModels);
      byProvider.push({
        provider: gemini.provider,
        models: [...gemini.allowlist],
        defaultModel: null,
      });
    }
    return {
      provider: anthropic.provider,
      models: [...anthropic.allowlist],
      defaultModel: anthropic.defaultModel,
      byProvider,
    };
  }
}
