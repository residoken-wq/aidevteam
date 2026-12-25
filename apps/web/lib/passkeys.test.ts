import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockBrowserSupportsWebAuthn,
  mockStartAuthentication,
  mockStartRegistration,
} = vi.hoisted(() => ({
  mockBrowserSupportsWebAuthn: vi.fn(),
  mockStartAuthentication: vi.fn(),
  mockStartRegistration: vi.fn(),
}));

vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: mockBrowserSupportsWebAuthn,
  startAuthentication: mockStartAuthentication,
  startRegistration: mockStartRegistration,
  WebAuthnError: class WebAuthnError extends Error {
    code: string;
    constructor({ message, code }: { message: string; code: string }) {
      super(message);
      this.code = code;
    }
  },
}));

import { performStepUp, registerPasskey } from "./passkeys";

describe("web passkeys client helper (SEC-2)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockBrowserSupportsWebAuthn.mockReset();
    mockStartAuthentication.mockReset();
    mockStartRegistration.mockReset();
    mockBrowserSupportsWebAuthn.mockReturnValue(true);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("performStepUp fails cleanly when browser does not support WebAuthn", async () => {
    mockBrowserSupportsWebAuthn.mockReturnValue(false);
    const res = await performStepUp();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("webauthn_unsupported");
    }
  });

  it("performStepUp returns 503 passkey_unavailable message when server is unconfigured", async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ statusCode: 503, message: "passkey_unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const res = await performStepUp();
    expect(res).toEqual({
      ok: false,
      status: 503,
      code: "passkey_unavailable",
      error: "Xác thực passkey chưa được cấu hình trên máy chủ.",
    });
  });

  it("performStepUp completes options -> startAuthentication -> verify flow", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ challenge: "abc123", rpId: "cc.example.com" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ verified: true, stepUpExpiresAt: "2026-12-25T11:05:00.000Z" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockStartAuthentication.mockResolvedValueOnce({
      id: "cred-1",
      rawId: "cred-1",
      type: "public-key",
      response: {
        clientDataJSON: "cdj",
        authenticatorData: "ad",
        signature: "sig",
      },
      clientExtensionResults: {},
    });

    const res = await performStepUp();
    expect(res).toEqual({
      ok: true,
      stepUpExpiresAt: "2026-12-25T11:05:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]![0]).toBe("/auth/step-up/options");
    expect(fetchMock.mock.calls[1]![0]).toBe("/auth/step-up/verify");
  });

  it("registerPasskey completes options -> startRegistration -> verify flow", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ challenge: "reg123" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "11111111-1111-1111-1111-111111111111",
            label: "Touch ID",
            transports: ["internal"],
            createdAt: "2026-12-25T11:00:00.000Z",
            lastUsedAt: null,
          }),
          {
            status: 201,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockStartRegistration.mockResolvedValueOnce({
      id: "cred-new",
      rawId: "cred-new",
      type: "public-key",
      response: {
        clientDataJSON: "cdj",
        attestationObject: "att",
      },
      clientExtensionResults: {},
    });

    const res = await registerPasskey("Touch ID");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.passkey.label).toBe("Touch ID");
    }
    expect(fetchMock.mock.calls[0]![0]).toBe("/auth/passkeys/registration/options");
    expect(fetchMock.mock.calls[1]![0]).toBe("/auth/passkeys/registration/verify");
  });
});
