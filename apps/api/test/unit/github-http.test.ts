import { describe, expect, it, vi } from "vitest";
import { GithubClientInputError, GithubHttpError } from "../../src/github/client/errors";
import {
  buildGithubRequestUrl,
  GithubEndpoint,
  GithubHttpClient,
} from "../../src/github/client/github-http";

const VALID_SHA = "a".repeat(40);

describe("GithubHttpClient (AC-3)", () => {
  it("rejects invalid owner, repo, or sha before calling fetch", async () => {
    const fakeFetch = vi.fn() as unknown as typeof fetch;
    const client = new GithubHttpClient({ fetchFn: fakeFetch });

    await expect(client.listOpenPullRequests("tok_test_1", "../x", "repo")).rejects.toThrow(
      GithubClientInputError,
    );
    await expect(client.listOpenPullRequests("tok_test_1", "owner", "a/b")).rejects.toThrow(
      GithubClientInputError,
    );
    await expect(client.listOpenPullRequests("tok_test_1", "..", "repo")).rejects.toThrow(
      GithubClientInputError,
    );
    await expect(client.listCheckRuns("tok_test_1", "owner", "repo", "a".repeat(39))).rejects.toThrow(
      GithubClientInputError,
    );
    await expect(client.getCombinedStatus("tok_test_1", "owner", "repo", "Z".repeat(40))).rejects.toThrow(
      GithubClientInputError,
    );

    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it("sets required GitHub REST headers and targets only https://api.github.com", async () => {
    const captured: Array<{ url: string; headers: Headers }> = [];
    const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      captured.push({ url: String(url), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    await client.listOpenPullRequests("tok_secret_value", "example-org", "repo-one");

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe(
      "https://api.github.com/repos/example-org/repo-one/pulls?state=open&per_page=100",
    );
    expect(captured[0]!.headers.get("Accept")).toBe("application/vnd.github+json");
    expect(captured[0]!.headers.get("X-GitHub-Api-Version")).toBe("2022-11-28");
    expect(captured[0]!.headers.get("User-Agent")).toBe("aidevteam-control-center");
    expect(captured[0]!.headers.get("Authorization")).toBe("Bearer tok_secret_value");
  });

  it("QA: never follows redirects (token must not be forwarded)", async () => {
    const inits: RequestInit[] = [];
    const fakeFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      inits.push(init ?? {});
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    await client.listOpenPullRequests("tok_test_1", "owner", "repo");
    expect(inits.length).toBeGreaterThan(0);
    for (const init of inits) expect(init.redirect).toBe("error");
  });

  it("stops pagination at 10 pages even if Link rel=next continues", async () => {
    let page = 0;
    const fakeFetch = vi.fn(async () => {
      page++;
      const nextPage = page + 1;
      return new Response(
        JSON.stringify([
          {
            id: 5000 + page,
            number: page,
            title: `PR ${page}`,
            state: "open",
            draft: false,
            head: { ref: `feat/${page}`, sha: VALID_SHA },
            base: { ref: "main", sha: "b".repeat(40) },
            user: { login: "test-user-01" },
            html_url: `https://github.com/example-org/repo-one/pull/${page}`,
            updated_at: "2026-12-01T10:00:00Z",
          },
        ]),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: `<https://api.github.com/repos/example-org/repo-one/pulls?state=open&per_page=100&page=${nextPage}>; rel="next"`,
          },
        },
      );
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    const prs = await client.listOpenPullRequests("tok_test", "example-org", "repo-one");
    expect(fakeFetch).toHaveBeenCalledTimes(10);
    expect(prs).toHaveLength(10);
  });

  it("classifies 403 with x-ratelimit-remaining: 0 as rate_limited with resetAt", async () => {
    const resetEpoch = 1_796_144_400;
    const fakeFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetEpoch),
        },
      });
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    try {
      await client.listOpenPullRequests("tok_test", "example-org", "repo-one");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GithubHttpError);
      const httpErr = err as GithubHttpError;
      expect(httpErr.kind).toBe("rate_limited");
      expect(httpErr.status).toBe(403);
      expect(httpErr.resetAt?.getTime()).toBe(resetEpoch * 1000);
    }
  });

  it("classifies timeout / abort as network", async () => {
    const fakeFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        });
      });
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch, timeoutMs: 25 });
    try {
      await client.listOpenPullRequests("tok_test", "example-org", "repo-one");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GithubHttpError);
      expect((err as GithubHttpError).kind).toBe("network");
    }
  });

  it("rejects responses larger than 5 MiB with invalid_response", async () => {
    const oversized = "x".repeat(5 * 1024 * 1024 + 10);
    const fakeFetch = vi.fn(async () => {
      return new Response(oversized, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    try {
      await client.listOpenPullRequests("tok_test", "example-org", "repo-one");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GithubHttpError);
      expect((err as GithubHttpError).kind).toBe("invalid_response");
    }
  });

  it("builds allowlisted write endpoint URLs without executing requests", () => {
    const built = buildGithubRequestUrl({
      endpoint: GithubEndpoint.CreateCheckRun,
      owner: "example-org",
      repo: "repo-one",
    });
    expect(built.method).toBe("POST");
    expect(built.url.toString()).toBe("https://api.github.com/repos/example-org/repo-one/check-runs");
  });

  it("createIssue sends POST /repos/{owner}/{repo}/issues and validates https://github.com/ html_url", async () => {
    const captured: Array<{ url: string; method?: string; body?: unknown }> = [];
    const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      captured.push({
        url: String(url),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(
        JSON.stringify({
          id: 9001,
          number: 42,
          title: "[proj#1] Test",
          state: "open",
          html_url: "https://github.com/example-org/repo-one/issues/42",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    const issue = await client.createIssue("tok_test_issue", "example-org", "repo-one", {
      title: "[proj#1] Test",
      body: "Body text",
    });
    expect(issue.number).toBe(42);
    expect(captured).toEqual([
      {
        url: "https://api.github.com/repos/example-org/repo-one/issues",
        method: "POST",
        body: { title: "[proj#1] Test", body: "Body text" },
      },
    ]);

    const badUrlFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 9002,
          number: 43,
          html_url: "https://evil.example.com/example-org/repo-one/issues/43",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const client2 = new GithubHttpClient({ fetchFn: badUrlFetch });
    await expect(
      client2.createIssue("tok_test_issue", "example-org", "repo-one", { title: "T", body: "B" }),
    ).rejects.toThrow(GithubHttpError);
  });

  it("D6-3: createPullRequest always sends draft=true and validates the html_url", async () => {
    const captured: Array<{ url: string; method?: string; body?: unknown }> = [];
    const okFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      captured.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ number: 7, html_url: "https://github.com/example-org/repo-one/pull/7" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const pr = await new GithubHttpClient({ fetchFn: okFetch }).createPullRequest("tok_test_pr", "example-org", "repo-one", {
      title: "[proj#1] T",
      head: "ai/t1-t-000000000001",
      base: "main",
      body: "B",
      draft: true,
    });
    expect(pr.number).toBe(7);
    expect(captured).toEqual([
      {
        url: "https://api.github.com/repos/example-org/repo-one/pulls",
        method: "POST",
        body: { title: "[proj#1] T", head: "ai/t1-t-000000000001", base: "main", body: "B", draft: true },
      },
    ]);
    const evilFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ number: 8, html_url: "https://evil.example.com/x/pull/8" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      new GithubHttpClient({ fetchFn: evilFetch }).createPullRequest("tok_test_pr", "example-org", "repo-one", {
        title: "T",
        head: "ai/t1",
        base: "main",
        body: "B",
        draft: true,
      }),
    ).rejects.toThrow(GithubHttpError);
  });

  it("getPullRequest and listPullRequestFiles hit allowlisted read endpoints with pagination", async () => {
    const urls: string[] = [];
    const fakeFetch = vi.fn(async (url: string | URL) => {
      const u = String(url);
      urls.push(u);
      if (u.endsWith("/pulls/12")) {
        return new Response(
          JSON.stringify({
            id: 9912,
            number: 12,
            title: "PR 12",
            state: "open",
            head: { ref: "ai/t1-pr", sha: VALID_SHA },
            base: { ref: "main", sha: "b".repeat(40) },
            updated_at: "2026-12-04T10:00:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.includes("/pulls/12/files") && !u.includes("page=2")) {
        return new Response(
          JSON.stringify([{ filename: "a.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+x" }]),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              link: `<https://api.github.com/repos/example-org/repo-one/pulls/12/files?per_page=100&page=2>; rel="next"`,
            },
          },
        );
      }
      return new Response(
        JSON.stringify([{ filename: "bin.png", status: "added", additions: 0, deletions: 0 }]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    const pr = await client.getPullRequest("tok_pr", "example-org", "repo-one", 12);
    expect(pr.head.sha).toBe(VALID_SHA);

    const files = await client.listPullRequestFiles("tok_pr", "example-org", "repo-one", 12);
    expect(files).toHaveLength(2);
    expect(files[0]!.patch).toContain("+x");
    expect(files[1]!.patch).toBeUndefined();
    expect(urls).toEqual([
      "https://api.github.com/repos/example-org/repo-one/pulls/12",
      "https://api.github.com/repos/example-org/repo-one/pulls/12/files?per_page=100",
      "https://api.github.com/repos/example-org/repo-one/pulls/12/files?per_page=100&page=2",
    ]);
  });

  it("createCheckRun hits POST /repos/{owner}/{repo}/check-runs and rejects unsafe html_url", async () => {
    const captured: Array<{ url: string; method: string; body: unknown }> = [];
    const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      captured.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(
        JSON.stringify({
          id: 99100,
          name: "claude-review",
          head_sha: VALID_SHA,
          status: "completed",
          conclusion: "success",
          html_url: "https://github.com/example-org/repo-one/runs/99100",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    const created = await client.createCheckRun("tok_test_check", "example-org", "repo-one", {
      name: "claude-review",
      head_sha: VALID_SHA,
      status: "completed",
      external_id: "11111111-1111-4111-8111-111111111111",
      conclusion: "success",
      output: { title: "PASS", summary: "AI quality check — not a human approval", text: "No findings." },
    });
    expect(created.id).toBe(99100);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("https://api.github.com/repos/example-org/repo-one/check-runs");
    expect(captured[0]!.method).toBe("POST");

    const badUrlFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 99101,
          html_url: "https://evil.example/runs/99101",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const client2 = new GithubHttpClient({ fetchFn: badUrlFetch });
    await expect(
      client2.createCheckRun("tok_test_check", "example-org", "repo-one", {
        name: "claude-review",
        head_sha: VALID_SHA,
        status: "completed",
        external_id: "11111111-1111-4111-8111-111111111111",
        conclusion: "neutral",
        output: { title: "INCONCLUSIVE", summary: "summary" },
      }),
    ).rejects.toThrow(GithubHttpError);
  });

  it("getIssueComment sends GET only, validates path params and html_url, and parses user/timestamps", async () => {
    const captured: Array<{ url: string; method: string }> = [];
    const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      captured.push({ url: String(url), method: init?.method ?? "GET" });
      return new Response(
        JSON.stringify({
          id: 7433253427,
          html_url: "https://github.com/example-org/repo-one/pull/105#issuecomment-7433253427",
          body: `/approve-uat sha256:${"a".repeat(64)}`,
          user: { id: 900000001, type: "User", login: "test-user-01" },
          created_at: "2026-12-05T06:18:27Z",
          updated_at: "2026-12-05T06:18:27Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    const comment = await client.getIssueComment("tok_test_comment", "example-org", "repo-one", 7433253427);
    expect(comment.id).toBe(7433253427);
    expect(comment.user?.id).toBe(900000001);
    expect(comment.user?.type).toBe("User");
    expect(captured).toEqual([
      {
        url: "https://api.github.com/repos/example-org/repo-one/issues/comments/7433253427",
        method: "GET",
      },
    ]);

    await expect(client.getIssueComment("tok_test_comment", "example-org", "repo-one", 0)).rejects.toThrow(
      GithubClientInputError,
    );

    const badUrlClient = new GithubHttpClient({
      fetchFn: vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: 7433253427,
            html_url: "https://evil.example/pull/105#issuecomment-7433253427",
            body: "x",
            user: { id: 900000001, type: "User" },
            created_at: "2026-12-05T06:18:27Z",
            updated_at: "2026-12-05T06:18:27Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ) as unknown as typeof fetch,
    });
    await expect(badUrlClient.getIssueComment("tok_test_comment", "example-org", "repo-one", 7433253427)).rejects.toThrow(
      GithubHttpError,
    );
  });

  it("UXR-16: listInstallationRepositories paginates via Link rel=next up to 10 pages and strips extra fields", async () => {
    const capturedUrls: string[] = [];
    let call = 0;
    const fakeFetch = vi.fn(async (url: string | URL) => {
      capturedUrls.push(String(url));
      call++;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            total_count: 2,
            repositories: [
              {
                id: 9001,
                full_name: "example-org/repo-one",
                private: true,
                archived: false,
                default_branch: "main",
                updated_at: "2026-12-01T10:00:00Z",
                description: "UNTRUSTED_EXTRA_DESCRIPTION",
                owner: { email: "leaked@example.com" },
              },
            ],
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"',
            },
          },
        );
      }
      return new Response(
        JSON.stringify({
          total_count: 2,
          repositories: [
            {
              id: 9002,
              full_name: "example-org/repo-two",
              private: false,
              archived: true,
              default_branch: null,
              updated_at: null,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const client = new GithubHttpClient({ fetchFn: fakeFetch });
    const repos = await client.listInstallationRepositories("tok_test_install");
    expect(capturedUrls).toEqual([
      "https://api.github.com/installation/repositories?per_page=100",
      "https://api.github.com/installation/repositories?per_page=100&page=2",
    ]);
    expect(repos).toEqual([
      {
        id: 9001,
        full_name: "example-org/repo-one",
        private: true,
        archived: false,
        default_branch: "main",
        updated_at: "2026-12-01T10:00:00Z",
      },
      {
        id: 9002,
        full_name: "example-org/repo-two",
        private: false,
        archived: true,
        default_branch: null,
        updated_at: null,
      },
    ]);
    expect(JSON.stringify(repos)).not.toContain("UNTRUSTED_EXTRA_DESCRIPTION");
    expect(JSON.stringify(repos)).not.toContain("leaked@example.com");
  });

  it("UXR-16: listInstallationRepositories rejects invalid response and stops at 10 pages", async () => {
    const badFetch = vi.fn(async () =>
      new Response(JSON.stringify({ wrong: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;
    const tok = ["gh", "s_"].join("") + "SecretTokenValue1234";
    const err = await new GithubHttpClient({ fetchFn: badFetch })
      .listInstallationRepositories(tok)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubHttpError);
    expect((err as GithubHttpError).kind).toBe("invalid_response");
    expect((err as Error).message).not.toContain(tok);

    let page = 0;
    const pagedFetch = vi.fn(async () => {
      page++;
      return new Response(
        JSON.stringify({
          repositories: [{ id: 9100 + page, full_name: `example-org/repo-${page}` }],
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: `<https://api.github.com/installation/repositories?per_page=100&page=${page + 1}>; rel="next"`,
          },
        },
      );
    }) as unknown as typeof fetch;

    const repos = await new GithubHttpClient({ fetchFn: pagedFetch }).listInstallationRepositories("tok_test");
    expect(pagedFetch).toHaveBeenCalledTimes(10);
    expect(repos).toHaveLength(10);
  });
});
