import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GitHubAuthError,
  GitHubClient,
  GitHubDisallowedEndpointError,
  GitHubRateLimitError,
} from "./github-client.mjs";

function fakeToken() {
  return ["gh", "p_"].join("") + "fakeClientTokenValue_".repeat(2);
}

describe("GitHubClient endpoint allowlist & security (item 13 & 14)", () => {
  it("allows only exact read endpoints and exact two write endpoints (issue comment, create PR)", async () => {
    const token = fakeToken();
    const calls = [];
    const client = new GitHubClient({
      repo: "example-owner/example-repo",
      token,
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method, headers: init.headers });
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => {
            if (init.method === "GET" && (url.includes("/issues") || url.includes("/pulls?"))) return [];
            if (init.method === "GET" && url.includes("/check-runs")) return { check_runs: [] };
            return { id: 1 };
          },
          text: async () => "log line",
        };
      },
    });

    await client.getSelfUser();
    await client.listOpenIssuesByLabel("agy-ready");
    await client.listIssueComments(12);
    await client.listOpenPullsForBranch("ai/t-1");
    await client.getPull(5);
    await client.listCheckRuns("a".repeat(40));
    await client.getJobLog(42);
    await client.createIssueComment(12, "hello");
    await client.createPullRequest({ title: "t", head: "ai/t-1", base: "main", body: "b" });

    assert.equal(calls.length, 9);
    for (const c of calls) {
      assert.ok(c.url.startsWith("https://api.github.com/"));
    }
  });

  it("throws GitHubDisallowedEndpointError on merge, approve, review, labels, delete branch, repo settings, workflow dispatch", async () => {
    const token = fakeToken();
    let fetchCalled = false;
    const client = new GitHubClient({
      repo: "example-owner/example-repo",
      token,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error("must not call fetch");
      },
    });

    const forbidden = [
      ["PUT", "/repos/example-owner/example-repo/pulls/5/merge"],
      ["POST", "/repos/example-owner/example-repo/pulls/5/reviews"],
      ["POST", "/repos/example-owner/example-repo/issues/5/labels"],
      ["PUT", "/repos/example-owner/example-repo/issues/5/labels"],
      ["DELETE", "/repos/example-owner/example-repo/issues/5/labels/agy"],
      ["DELETE", "/repos/example-owner/example-repo/git/refs/heads/ai/t-1"],
      ["PATCH", "/repos/example-owner/example-repo"],
      ["POST", "/repos/example-owner/example-repo/actions/workflows/ci.yml/dispatches"],
      ["PATCH", "/repos/example-owner/example-repo/pulls/5"],
      ["PATCH", "/repos/example-owner/example-repo/issues/5"],
      ["POST", "/repos/other-owner/other-repo/issues/5/comments"],
    ];

    for (const [method, apiPath] of forbidden) {
      await assert.rejects(
        () => client.request(method, apiPath, { body: {} }),
        GitHubDisallowedEndpointError,
        `Expected throw for ${method} ${apiPath}`,
      );
    }
    assert.equal(fetchCalled, false);
  });

  it("--dry-run performs zero writes and blocks POST requests before fetch", async () => {
    const token = fakeToken();
    const methods = [];
    const client = new GitHubClient({
      repo: "example-owner/example-repo",
      token,
      dryRun: true,
      fetchImpl: async (url, init) => {
        methods.push(init.method);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ id: 1 }),
        };
      },
    });

    await client.getSelfUser();
    assert.deepEqual(methods, ["GET"]);

    await assert.rejects(
      () => client.createIssueComment(1, "hi"),
      /dry-run/i,
    );
    await assert.rejects(
      () => client.createPullRequest({ title: "t", head: "ai/x", base: "main", body: "b" }),
      /dry-run/i,
    );
    assert.deepEqual(methods, ["GET"]);
  });

  it("stops immediately with GitHubAuthError on 401/403 (non-ratelimit) and never leaks token", async () => {
    const token = fakeToken();
    for (const status of [401, 403]) {
      let count = 0;
      const client = new GitHubClient({
        repo: "example-owner/example-repo",
        token,
        fetchImpl: async () => {
          count++;
          return {
            ok: false,
            status,
            headers: new Headers(),
            json: async () => ({ message: `Bad credentials ${token}` }),
            text: async () => `Bad credentials ${token}`,
          };
        },
      });

      await assert.rejects(
        () => client.getSelfUser(),
        (err) => {
          assert.ok(err instanceof GitHubAuthError);
          assert.equal(err.status, status);
          assert.equal(err.message.includes(token), false);
          return true;
        },
      );
      assert.equal(count, 1, "Must not retry on 401/403");
    }
  });

  it("parses retry-after and x-ratelimit-reset on 429 or 403 rate limit", async () => {
    const token = fakeToken();
    const clientA = new GitHubClient({
      repo: "example-owner/example-repo",
      token,
      nowMs: () => 1_700_000_000_000,
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: new Headers({ "retry-after": "120" }),
        text: async () => "rate limit",
      }),
    });

    await assert.rejects(
      () => clientA.getSelfUser(),
      (err) => {
        assert.ok(err instanceof GitHubRateLimitError);
        assert.equal(err.retryAtMs, 1_700_000_120_000);
        return true;
      },
    );

    const resetEpochSec = 1_700_000_300;
    const clientB = new GitHubClient({
      repo: "example-owner/example-repo",
      token,
      nowMs: () => 1_700_000_000_000,
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        headers: new Headers({
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetEpochSec),
        }),
        text: async () => "API rate limit exceeded",
      }),
    });

    await assert.rejects(
      () => clientB.getSelfUser(),
      (err) => {
        assert.ok(err instanceof GitHubRateLimitError);
        assert.equal(err.retryAtMs, resetEpochSec * 1000);
        return true;
      },
    );
  });

  it("does not forward Authorization header on job log redirects", async () => {
    const token = fakeToken();
    const seenAuth = [];
    const client = new GitHubClient({
      repo: "example-owner/example-repo",
      token,
      fetchImpl: async (url, init) => {
        seenAuth.push({ url, hasAuth: Boolean(init.headers?.Authorization || init.headers?.authorization) });
        if (url.startsWith("https://api.github.com/")) {
          return {
            ok: false,
            status: 302,
            headers: new Headers({ location: "https://objects.githubusercontent.com/logs/123" }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => "job log ok",
        };
      },
    });

    const log = await client.getJobLog(99);
    assert.equal(log, "job log ok");
    assert.deepEqual(seenAuth, [
      { url: "https://api.github.com/repos/example-owner/example-repo/actions/jobs/99/logs", hasAuth: true },
      { url: "https://objects.githubusercontent.com/logs/123", hasAuth: false },
    ]);
  });
});
