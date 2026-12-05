import { Inject, Injectable, Logger, Optional, type LoggerService } from "@nestjs/common";
import type { ParseReleasePolicyResult } from "@aidevteam/contracts";
import type { AppConfig } from "../config";
import { APP_CONFIG } from "../tokens";
import { loadReleasePolicy, type LoadReleasePolicyOptions } from "./policy-loader";

export const POLICY_LOADER = Symbol("POLICY_LOADER");

export type LoadReleasePolicyFn = (options?: LoadReleasePolicyOptions) => ParseReleasePolicyResult;

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);
  for (const prop of Object.values(value)) {
    deepFreeze(prop, seen);
  }
  return Object.freeze(value);
}

/**
 * Loads the active release approval policy once at startup and exposes an immutable snapshot.
 * Never throws on missing/invalid policy; logs only version or failure reason (never file content or paths).
 */
@Injectable()
export class PolicyService {
  private readonly activePolicy: ParseReleasePolicyResult;
  private readonly logger: LoggerService;

  constructor(
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
    @Optional() @Inject(POLICY_LOADER) loadPolicy?: LoadReleasePolicyFn,
    @Optional() logger?: LoggerService,
  ) {
    this.logger = logger ?? new Logger(PolicyService.name);
    const loader = loadPolicy ?? loadReleasePolicy;
    let loaded: ParseReleasePolicyResult;
    try {
      loaded = loader({ filePath: config?.approvalPolicyFile ?? null });
    } catch {
      loaded = {
        ok: false,
        reason: "policy_invalid",
        message: "policy loader failed unexpectedly",
      };
    }
    this.activePolicy = deepFreeze(loaded);
    if (this.activePolicy.ok) {
      this.logger.log(`policy_loaded version=${this.activePolicy.version}`);
    } else {
      this.logger.warn(`policy_unavailable reason=${this.activePolicy.reason}`);
    }
  }

  getActivePolicy(): ParseReleasePolicyResult {
    return this.activePolicy;
  }
}
