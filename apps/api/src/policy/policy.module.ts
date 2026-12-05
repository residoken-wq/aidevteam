import { Module, type DynamicModule } from "@nestjs/common";
import type { AppConfig } from "../config";
import { APP_CONFIG } from "../tokens";
import { POLICY_LOADER, PolicyService, type LoadReleasePolicyFn } from "./policy.service";

export interface PolicyModuleOptions {
  config?: AppConfig;
  loadPolicy?: LoadReleasePolicyFn;
}

@Module({
  providers: [PolicyService],
  exports: [PolicyService],
})
export class PolicyModule {
  static forRoot(options: PolicyModuleOptions = {}): DynamicModule {
    return {
      module: PolicyModule,
      providers: [
        ...(options.config ? [{ provide: APP_CONFIG, useValue: options.config }] : []),
        ...(options.loadPolicy ? [{ provide: POLICY_LOADER, useValue: options.loadPolicy }] : []),
        PolicyService,
      ],
      exports: [PolicyService],
    };
  }
}
