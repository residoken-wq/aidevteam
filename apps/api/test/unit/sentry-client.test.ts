import { describe, expect, it, vi } from "vitest";
import {
  buildRedactedSentryEvidence,
  checkSentryScope,
  SENTRY_ALLOWED_ORIGINS,
  SENTRY_DEFAULT_TIMEOUT_MS,
  SENTRY_MAX_RESPONSE_BYTES,
  SENTRY_MAX_TIMEOUT_MS,
  SentryClientError,
  SentryHttpClient,
  validateSentryApiBaseUrl,
} from "../../src/support/evidence/sentry-client";

const VALID_EVENT_ID = "0123456789abcdef0123456789abcdef";
const FAKE_TOKEN = ["snt", "rys_"].join("") + "fake_token_value_1234567890";

describe("SentryHttpClient & helpers (P8-06C)", () => {
  it("allows only https://sentry.io by default and rejects non-allowlisted, userinfo, non-https, and private/local hosts", () => {
    expect([...SENTRY_ALLOWED_ORIGINS]).toEqual(["https://sentry.io"]);
    expect(validateSentryApiBaseUrl("https://sentry.io").origin).toBe("https://sentry.io");

    const badOrigins = [
      "https://us.sentry.io",
      "https://de.sentry.io",
      "https://evil.example.com",
      "http://sentry.io",
      "https://sentry.io/",
      "https://sentry.io/api/0",
      "https://sentry.io?x=1",
      "https://sentry.io#frag",
      ["https://", "user", ":", "pass", "@sentry.io"].join(""),
      "https://localhost",
      "https://127.0.0.1",
      "https://169.254.169.254",
      "https://10.0.0.1",
      "https://[::1]",
      "https://sentry.io\u0000",
    ];

    for (const origin of badOrigins) {
      expect(() => validateSentryApiBaseUrl(origin)).toThrow(SentryClientError);
    }
  });

  it("passes GET, redirect:'error', AbortSignal timeout, Authorization Bearer, and URL-encoded path segments", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          projectID: "42",
          eventID: VALID_EVENT_ID,
          groupID: "999",
          title: "TypeError: Cannot read properties of undefined",
          dateCreated: "2026-12-28T01:00:00Z",
          platform: "javascript",
          tags: [{ key: "environment", value: "staging" }],
          // Extra fields must be stripped by Zod and never returned
          entries: [{ type: "exception", data: { values: [{ stacktrace: { frames: [] } }] } }],
          user: { email: "secret@example.com" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const client = new SentryHttpClient({ fetchFn: fetchSpy as unknown as typeof fetch });
    const event = await client.fetchEvent({
      apiBaseUrl: "https://sentry.io",
      orgSlug: "acme.org",
      projectRef: "42",
      eventId: VALID_EVENT_ID,
      token: FAKE_TOKEN,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(capturedUrl).toBe(
      `https://sentry.io/api/0/projects/acme.org/42/events/${VALID_EVENT_ID}/`,
    );
    expect(capturedInit?.method).toBe("GET");
    expect(capturedInit?.redirect).toBe("error");
    expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);
    expect((capturedInit?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${FAKE_TOKEN}`,
    );

    expect(event.projectID).toBe("42");
    expect(event.eventID).toBe(VALID_EVENT_ID);
    expect((event as Record<string, unknown>).entries).toBeUndefined();
    expect((event as Record<string, unknown>).user).toBeUndefined();
  });

  it("caps timeout to SENTRY_MAX_TIMEOUT_MS (15000ms) and aborts slow requests with timeout error", async () => {
    expect(SENTRY_DEFAULT_TIMEOUT_MS).toBe(8_000);
    expect(SENTRY_MAX_TIMEOUT_MS).toBe(15_000);

    const fetchSpy = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        });
      });
    });

    const client = new SentryHttpClient({
      fetchFn: fetchSpy as unknown as typeof fetch,
      timeoutMs: 25,
    });

    await expect(
      client.fetchEvent({
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("rejects host outside allowlist without calling fetch", async () => {
    const fetchSpy = vi.fn();
    const client = new SentryHttpClient({ fetchFn: fetchSpy as unknown as typeof fetch });

    await expect(
      client.fetchEvent({
        apiBaseUrl: "https://de.sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: "disallowed_host" });

    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("rejects responses exceeding 256 KiB via Content-Length and via streaming byte count", async () => {
    const overClFetch = vi.fn(async () => {
      return new Response("{}", {
        status: 200,
        headers: { "content-length": String(SENTRY_MAX_RESPONSE_BYTES + 1) },
      });
    });
    const client1 = new SentryHttpClient({ fetchFn: overClFetch as unknown as typeof fetch });
    await expect(
      client1.fetchEvent({
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: "response_too_large" });

    const chunk = new Uint8Array(64 * 1024).fill(0x61);
    let cancelled = false;
    let pullCount = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount++;
        if (pullCount <= 10) {
          controller.enqueue(chunk);
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const streamFetch = vi.fn(async () => new Response(stream, { status: 200 }));
    const client2 = new SentryHttpClient({ fetchFn: streamFetch as unknown as typeof fetch });

    await expect(
      client2.fetchEvent({
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: "response_too_large" });
    expect(cancelled).toBe(true);
  });

  it("blocks redirect responses and maps 404 to sentry_not_found without leaking token", async () => {
    const redirectFetch = vi.fn(async () => {
      throw new TypeError(`unexpected redirect with Bearer ${FAKE_TOKEN}`);
    });
    const client1 = new SentryHttpClient({ fetchFn: redirectFetch as unknown as typeof fetch });

    let caughtErr: unknown;
    try {
      await client1.fetchEvent({
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      });
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(SentryClientError);
    expect((caughtErr as SentryClientError).code).toBe("redirect_blocked");
    expect((caughtErr as Error).message).not.toContain(FAKE_TOKEN);

    const notFoundFetch = vi.fn(async () => new Response("{}", { status: 404 }));
    const client2 = new SentryHttpClient({ fetchFn: notFoundFetch as unknown as typeof fetch });
    await expect(
      client2.fetchEvent({
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: "sentry_not_found" });
  });

  it("rejects null bytes in Sentry response fields", async () => {
    const nullByteFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          projectID: "42",
          eventID: VALID_EVENT_ID,
          title: "bad\u0000title",
          tags: [],
        }),
        { status: 200 },
      );
    });
    const client = new SentryHttpClient({ fetchFn: nullByteFetch as unknown as typeof fetch });

    await expect(
      client.fetchEvent({
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme",
        projectRef: "42",
        eventId: VALID_EVENT_ID,
        token: FAKE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("enforces numeric projectID match (slug config cannot verify -> scope_mismatch) and environment tag check", () => {
    const baseEvent = {
      projectID: "42",
      eventID: VALID_EVENT_ID,
      groupID: "999",
      title: "Error",
      dateCreated: "2026-12-28T01:00:00Z",
      platform: "node",
      tags: [{ key: "environment", value: "staging" }],
    };

    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        baseEvent,
      ),
    ).toEqual({ ok: true, environment: "staging" });

    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: null, expectedEventId: VALID_EVENT_ID },
        baseEvent,
      ),
    ).toEqual({ ok: true, environment: "staging" });

    // Slug config cannot be verified against numeric projectID -> fail closed
    expect(
      checkSentryScope(
        { providerProjectRef: "web-app", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        baseEvent,
      ).ok,
    ).toBe(false);

    // Different projectID -> scope_mismatch
    expect(
      checkSentryScope(
        { providerProjectRef: "99", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        baseEvent,
      ).ok,
    ).toBe(false);

    // Different environment tag -> scope_mismatch
    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "production", expectedEventId: VALID_EVENT_ID },
        baseEvent,
      ).ok,
    ).toBe(false);

    // Missing environment tag when providerEnvironment is set -> scope_mismatch
    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        { ...baseEvent, tags: [] },
      ).ok,
    ).toBe(false);
  });

  it("compares normalized eventID against requested sentry_event_id (case/dash match vs event_id_mismatch)", () => {
    const baseEvent = {
      projectID: "42",
      eventID: VALID_EVENT_ID,
      groupID: "999",
      title: "Error",
      dateCreated: "2026-12-28T01:00:00Z",
      platform: "node",
      tags: [{ key: "environment", value: "staging" }],
    };
    const dashedUpperEventId = "01234567-89AB-CDEF-0123-456789ABCDEF";

    // Uppercase 32-hex response matches lowercase normalized request
    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        { ...baseEvent, eventID: VALID_EVENT_ID.toUpperCase() },
      ),
    ).toEqual({ ok: true, environment: "staging" });

    // Dashed uppercase UUID response matches lowercase 32-hex request
    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        { ...baseEvent, eventID: dashedUpperEventId },
      ),
    ).toEqual({ ok: true, environment: "staging" });

    // Dashed UUID request matches lowercase 32-hex response
    expect(
      checkSentryScope(
        {
          providerProjectRef: "42",
          providerEnvironment: "staging",
          expectedEventId: dashedUpperEventId,
        },
        baseEvent,
      ),
    ).toEqual({ ok: true, environment: "staging" });

    // Different 32-hex eventID -> event_id_mismatch
    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        { ...baseEvent, eventID: "fedcba9876543210fedcba9876543210" },
      ),
    ).toEqual({ ok: false, environment: "staging", reason: "event_id_mismatch" });

    // Non-hex / malformed eventID -> event_id_mismatch
    expect(
      checkSentryScope(
        { providerProjectRef: "42", providerEnvironment: "staging", expectedEventId: VALID_EVENT_ID },
        { ...baseEvent, eventID: "not-a-sentry-event-id" },
      ),
    ).toEqual({ ok: false, environment: "staging", reason: "event_id_mismatch" });
  });

  it("redacts email, phone, and bearer token in title & metadata and validates external_url against allowlist", () => {
    const built = buildRedactedSentryEvidence(
      {
        apiBaseUrl: "https://sentry.io",
        orgSlug: "acme-org",
        normalizedEventId: VALID_EVENT_ID,
        environment: "staging",
      },
      {
        projectID: "42",
        eventID: VALID_EVENT_ID,
        groupID: "999",
        title: "Failed for user alice@example.com phone 0912345678 Bearer super_secret_token_999",
        dateCreated: "2026-12-28T01:00:00Z",
        platform: "node",
        tags: [{ key: "environment", value: "staging" }],
      },
    );

    expect(built.summaryRedacted).toContain("[REDACTED]");
    expect(built.summaryRedacted).not.toContain("alice@example.com");
    expect(built.summaryRedacted).not.toContain("0912345678");
    expect(built.summaryRedacted).not.toContain("super_secret_token_999");
    expect(built.externalUrl).toBe(
      `https://sentry.io/organizations/acme-org/issues/999/events/${VALID_EVENT_ID}/`,
    );
    expect(Object.keys(built.metadataRedacted).sort()).toEqual([
      "dateCreated",
      "environment",
      "eventID",
      "groupID",
      "platform",
      "projectID",
    ]);
  });
});
