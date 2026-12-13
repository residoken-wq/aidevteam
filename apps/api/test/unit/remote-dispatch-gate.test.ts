import { describe, expect, it } from "vitest";
import { isRemoteCodingDispatchEnabled } from "../../src/runs/remote-dispatch-gate";
import { testConfig } from "../helpers";

describe("isRemoteCodingDispatchEnabled (D6-8)", () => {
  const tokenSha256 = ["a".repeat(64)];

  it("returns false when workerApi is undefined", () => {
    expect(isRemoteCodingDispatchEnabled(testConfig({ workerApi: undefined }))).toBe(false);
    expect(isRemoteCodingDispatchEnabled(undefined)).toBe(false);
  });

  it("returns false when workerApi.enabled is false", () => {
    expect(
      isRemoteCodingDispatchEnabled(
        testConfig({
          workerApi: {
            enabled: false,
            tokenSha256,
            leaseMs: 120_000,
            heartbeatMs: 40_000,
            coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
          },
        }),
      ),
    ).toBe(false);
  });

  it("returns false when workerApi.enabled is true and coding is undefined", () => {
    expect(
      isRemoteCodingDispatchEnabled(
        testConfig({
          workerApi: {
            enabled: true,
            tokenSha256,
            leaseMs: 120_000,
            heartbeatMs: 40_000,
          },
        }),
      ),
    ).toBe(false);
  });

  it("returns false when workerApi.enabled is true and coding.enabled is false", () => {
    expect(
      isRemoteCodingDispatchEnabled(
        testConfig({
          workerApi: {
            enabled: true,
            tokenSha256,
            leaseMs: 120_000,
            heartbeatMs: 40_000,
            coding: { enabled: false, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
          },
        }),
      ),
    ).toBe(false);
  });

  it("returns true only when both workerApi.enabled and workerApi.coding.enabled are true", () => {
    expect(
      isRemoteCodingDispatchEnabled(
        testConfig({
          workerApi: {
            enabled: true,
            tokenSha256,
            leaseMs: 120_000,
            heartbeatMs: 40_000,
            coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
          },
        }),
      ),
    ).toBe(true);
  });
});
