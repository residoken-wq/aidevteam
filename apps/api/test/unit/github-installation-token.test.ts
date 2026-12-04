import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GithubAppJwtSigner } from "../../src/github/client/app-jwt";
import { GithubHttpClient } from "../../src/github/client/github-http";
import {
  InstallationTokenProvider,
  ISSUE_CREATE_GITHUB_PERMISSIONS,
  RECONCILE_GITHUB_PERMISSIONS,
} from "../../src/github/client/installation-token";

const FAKE_TOKEN_1 = "tok_fake_installation_alpha_1111111111";
const FAKE_TOKEN_2 = "tok_fake_installation_beta_2222222222";

function createTestSigner(): GithubAppJwtSigner {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return new GithubAppJwtSigner(6002521, privateKey);
}

describe("InstallationTokenProvider (AC-2)", () => {
  it("deduplicates 5 concurrent getToken calls into 1 HTTP request (single-flight) and sends minimal permissions", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
    const expiresAt = new Date(nowMs + 60 * 60 * 1000).toISOString();

    let callCount = 0;
    let capturedBody: unknown = null;
    let resolveFetch!: (res: Response) => void;

    const fakeFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      callCount++;
      capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch, now: () => nowMs });
    const provider = new InstallationTokenProvider({
      installationId: 187716338,
      signer: createTestSigner(),
      httpClient: http,
      now: () => nowMs,
    });

    const promises = Array.from({ length: 5 }, () => provider.getToken(RECONCILE_GITHUB_PERMISSIONS));
    await Promise.resolve();
    expect(callCount).toBe(1);

    resolveFetch(
      new Response(JSON.stringify({ token: FAKE_TOKEN_1, expires_at: expiresAt }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const tokens = await Promise.all(promises);
    expect(tokens).toEqual([FAKE_TOKEN_1, FAKE_TOKEN_1, FAKE_TOKEN_1, FAKE_TOKEN_1, FAKE_TOKEN_1]);
    expect(callCount).toBe(1);
    expect(capturedBody).toEqual({
      permissions: {
        pull_requests: "read",
        checks: "read",
        statuses: "read",
        metadata: "read",
      },
    });
  });

  it("refreshes the cached token when within 5 minutes of expiration and separates caches by permission set", async () => {
    let nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
    const responses = [
      { token: FAKE_TOKEN_1, expires_at: new Date(nowMs + 60 * 60 * 1000).toISOString() },
      { token: FAKE_TOKEN_2, expires_at: new Date(nowMs + 120 * 60 * 1000).toISOString() },
      { token: "tok_fake_other_perms_3333333333", expires_at: new Date(nowMs + 120 * 60 * 1000).toISOString() },
    ];

    const fakeFetch = vi.fn(async () => {
      const next = responses.shift()!;
      return new Response(JSON.stringify(next), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch, now: () => nowMs });
    const provider = new InstallationTokenProvider({
      installationId: 187716338,
      signer: createTestSigner(),
      httpClient: http,
      now: () => nowMs,
    });

    expect(await provider.getToken(RECONCILE_GITHUB_PERMISSIONS)).toBe(FAKE_TOKEN_1);
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    // 50 minutes later (10 min left > 5 min buffer): cache hit
    nowMs += 50 * 60 * 1000;
    expect(await provider.getToken(RECONCILE_GITHUB_PERMISSIONS)).toBe(FAKE_TOKEN_1);
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    // 6 minutes later (4 min left <= 5 min buffer): refreshes
    nowMs += 6 * 60 * 1000;
    expect(await provider.getToken(RECONCILE_GITHUB_PERMISSIONS)).toBe(FAKE_TOKEN_2);
    expect(fakeFetch).toHaveBeenCalledTimes(2);

    // Different permission set uses a distinct cache entry
    expect(await provider.getToken({ metadata: "read" })).toBe("tok_fake_other_perms_3333333333");
    expect(fakeFetch).toHaveBeenCalledTimes(3);
  });

  it("never leaks the token in error messages when a subsequent API call returns 401", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
    const expiresAt = new Date(nowMs + 60 * 60 * 1000).toISOString();

    const fakeFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: FAKE_TOKEN_1, expires_at: expiresAt }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: `Bad credentials for ${FAKE_TOKEN_1}` }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      ) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch, now: () => nowMs });
    const provider = new InstallationTokenProvider({
      installationId: 187716338,
      signer: createTestSigner(),
      httpClient: http,
      now: () => nowMs,
    });

    const token = await provider.getToken(RECONCILE_GITHUB_PERMISSIONS);
    try {
      await http.listOpenPullRequests(token, "example-org", "repo-one");
      expect.unreachable();
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain(FAKE_TOKEN_1);
      expect(msg).toContain("401");
    }
  });

  it("scopes installation tokens to exact repository_ids and separates cache entries per repo", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
    const expiresAt = new Date(nowMs + 60 * 60 * 1000).toISOString();
    const bodies: unknown[] = [];

    const fakeFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
      return new Response(
        JSON.stringify({ token: `tok_repo_${bodies.length}`, expires_at: expiresAt }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const http = new GithubHttpClient({ fetchFn: fakeFetch, now: () => nowMs });
    const provider = new InstallationTokenProvider({
      installationId: 187716338,
      signer: createTestSigner(),
      httpClient: http,
      now: () => nowMs,
    });

    const t1 = await provider.getToken(ISSUE_CREATE_GITHUB_PERMISSIONS, undefined, [900000901]);
    const t1Again = await provider.getToken(ISSUE_CREATE_GITHUB_PERMISSIONS, undefined, [900000901]);
    const t2 = await provider.getToken(ISSUE_CREATE_GITHUB_PERMISSIONS, undefined, [900000902]);

    expect(t1).toBe("tok_repo_1");
    expect(t1Again).toBe("tok_repo_1");
    expect(t2).toBe("tok_repo_2");
    expect(fakeFetch).toHaveBeenCalledTimes(2);
    expect(bodies).toEqual([
      {
        permissions: { issues: "write", metadata: "read" },
        repository_ids: [900000901],
      },
      {
        permissions: { issues: "write", metadata: "read" },
        repository_ids: [900000902],
      },
    ]);
  });
});
