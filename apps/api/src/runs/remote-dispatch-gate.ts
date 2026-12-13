import type { AppConfig } from "../config";

/**
 * D6-8: Dispatching or retrying runs on a "remote_coding" worker requires both the Worker API
 * and its coding services to be enabled on Control Center (enablement rung >= 2).
 */
export function isRemoteCodingDispatchEnabled(config: Pick<AppConfig, "workerApi"> | undefined): boolean {
  return config?.workerApi?.enabled === true && config?.workerApi?.coding?.enabled === true;
}
