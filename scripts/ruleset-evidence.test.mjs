import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_APP_ID,
  REQUIRED_STATUS_CHECKS,
  evaluateRulesetEvidence,
  runRulesetEvidence,
} from "./ruleset-evidence.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Fake numeric source id: the evaluator only checks that a source is pinned, not which one.
const FAKE_ACTIONS_INTEGRATION_ID = 900000101;

function makeEnforcedRuleset(overrides = {}) {
  return {
    id: 101,
    name: "protect-main",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    bypass_actors: [],
    rules: [
      { type: "pull_request", parameters: { required_approving_review_count: 0 } },
      {
        type: "required_status_checks",
        parameters: {
          required_status_checks: REQUIRED_STATUS_CHECKS.map((context) => ({ context, integration_id: FAKE_ACTIONS_INTEGRATION_ID })),
        },
      },
      { type: "non_fast_forward" },
      { type: "deletion" },
    ],
    ...overrides,
  };
}

function makeBufferStream() {
  let out = "";
  return {
    stream: {
      write(chunk) {
        out += String(chunk);
      },
    },
    read: () => out,
  };
}

describe("evaluateRulesetEvidence", () => {
  it("returns ENFORCED when all required rules pass and no bypass actors exist", () => {
    const rs = makeEnforcedRuleset();
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.status, "ENFORCED");
    assert.ok(res.checks.every((c) => c.status === "PASS"));
  });

  it("returns E5 FAIL, E6 FAIL, and NOT_ENFORCED when Integration 6002521 is a bypass actor", () => {
    const rs = makeEnforcedRuleset({
      bypass_actors: [{ actor_id: CLAUDE_APP_ID, actor_type: "Integration", bypass_mode: "always" }],
    });
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.status, "NOT_ENFORCED");
    assert.equal(res.checks.find((c) => c.id === "E5").status, "FAIL");
    assert.equal(res.checks.find((c) => c.id === "E6").status, "FAIL");
  });

  it("returns E5 UNKNOWN and UNVERIFIED when bypass_actors is missing in ruleset response", () => {
    const rs = makeEnforcedRuleset();
    delete rs.bypass_actors;
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.status, "UNVERIFIED");
    assert.equal(res.checks.find((c) => c.id === "E5").status, "UNKNOWN");
  });

  it("returns E3 FAIL when e2e is missing from required status checks", () => {
    const rs = makeEnforcedRuleset({
      rules: [
        { type: "pull_request" },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: ["ci", "build (api)", "build (web)"].map((context) => ({ context, integration_id: FAKE_ACTIONS_INTEGRATION_ID })),
          },
        },
        { type: "non_fast_forward" },
        { type: "deletion" },
      ],
    });
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.status, "NOT_ENFORCED");
    assert.equal(res.checks.find((c) => c.id === "E3").status, "FAIL");
    assert.match(res.checks.find((c) => c.id === "E3").detail, /e2e/);
  });

  it("returns E3 PASS when only ci and e2e are required (build checks are not required, D-2026-12-21-02)", () => {
    const rs = makeEnforcedRuleset({
      rules: [
        { type: "pull_request", parameters: { required_approving_review_count: 0 } },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: ["ci", "e2e"].map((context) => ({ context, integration_id: FAKE_ACTIONS_INTEGRATION_ID })),
          },
        },
        { type: "non_fast_forward" },
        { type: "deletion" },
      ],
    });
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.checks.find((c) => c.id === "E3").status, "PASS");
    assert.equal(res.status, "ENFORCED");
  });

  it("returns E3 FAIL when ci is missing from required status checks", () => {
    const rs = makeEnforcedRuleset({
      rules: [
        { type: "pull_request" },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: ["e2e"].map((context) => ({ context, integration_id: FAKE_ACTIONS_INTEGRATION_ID })),
          },
        },
        { type: "non_fast_forward" },
        { type: "deletion" },
      ],
    });
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.checks.find((c) => c.id === "E3").status, "FAIL");
    assert.match(res.checks.find((c) => c.id === "E3").detail, /ci/);
  });

  it("returns E1 FAIL and NOT_ENFORCED when branch protection is 404 (null) and no ruleset exists", () => {
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: [],
      rulesets: [],
      branchProtection: null,
    });
    assert.equal(res.status, "NOT_ENFORCED");
    assert.equal(res.checks.find((c) => c.id === "E1").status, "FAIL");
  });

  it("keeps E6 PASS with warning note when claude-review is in required checks without Integration bypass", () => {
    const rs = makeEnforcedRuleset({
      rules: [
        { type: "pull_request" },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [...REQUIRED_STATUS_CHECKS, "claude-review"].map((context) => ({ context, integration_id: FAKE_ACTIONS_INTEGRATION_ID })),
          },
        },
        { type: "non_fast_forward" },
        { type: "deletion" },
      ],
    });
    const res = evaluateRulesetEvidence({
      branch: "main",
      branchRules: rs.rules,
      rulesets: [rs],
      branchProtection: null,
    });
    assert.equal(res.status, "ENFORCED");
    assert.equal(res.checks.find((c) => c.id === "E6").status, "PASS");
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /claude-review/);
  });
});

describe("unpinned required checks", () => {
  it("warns when required checks have no pinned source, without changing the verdict", () => {
    const rs = makeEnforcedRuleset({
      rules: [
        { type: "pull_request", parameters: { required_approving_review_count: 0 } },
        {
          type: "required_status_checks",
          parameters: { required_status_checks: REQUIRED_STATUS_CHECKS.map((context) => ({ context })) },
        },
        { type: "non_fast_forward" },
        { type: "deletion" },
      ],
    });
    const res = evaluateRulesetEvidence({ branch: "main", branchRules: rs.rules, rulesets: [rs], branchProtection: null });
    assert.equal(res.status, "ENFORCED");
    const w = res.warnings.find((x) => /without a pinned source/.test(x));
    assert.ok(w, "expected unpinned-source warning");
    for (const name of REQUIRED_STATUS_CHECKS) assert.ok(w.includes(name));
  });

  it("does not warn when every required check is pinned", () => {
    const rs = makeEnforcedRuleset();
    const res = evaluateRulesetEvidence({ branch: "main", branchRules: rs.rules, rulesets: [rs], branchProtection: null });
    assert.ok(!res.warnings.some((x) => /without a pinned source/.test(x)));
  });
});

describe("runRulesetEvidence CLI", () => {
  it("exits 2 on shell injection attempt in --repo", async () => {
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    let called = false;
    const code = await runRulesetEvidence({
      argv: ["--repo", "a/b;rm -rf"],
      ghApiGet: async () => {
        called = true;
        return [];
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    assert.equal(code, 2);
    assert.equal(called, false);
    assert.match(stderr.read(), /Invalid --repo/);
  });

  it("handles 404 Branch not protected and prints JSON when --json is passed", async () => {
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const endpoints = [];
    const rs = makeEnforcedRuleset();

    const code = await runRulesetEvidence({
      argv: ["--repo", "residoken-wq/aidevteam", "--branch", "main", "--json"],
      ghApiGet: async (endpoint) => {
        endpoints.push(endpoint);
        if (endpoint === "repos/residoken-wq/aidevteam/rules/branches/main") return rs.rules;
        if (endpoint === "repos/residoken-wq/aidevteam/rulesets") return [{ id: 101 }];
        if (endpoint === "repos/residoken-wq/aidevteam/rulesets/101") return rs;
        if (endpoint === "repos/residoken-wq/aidevteam/branches/main/protection") {
          throw new Error("gh: Branch not protected (HTTP 404)");
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0);
    assert.deepEqual(endpoints, [
      "repos/residoken-wq/aidevteam/rules/branches/main",
      "repos/residoken-wq/aidevteam/rulesets",
      "repos/residoken-wq/aidevteam/rulesets/101",
      "repos/residoken-wq/aidevteam/branches/main/protection",
    ]);
    const parsed = JSON.parse(stdout.read());
    assert.equal(parsed.status, "ENFORCED");
    assert.equal(parsed.repo, "residoken-wq/aidevteam");
  });

  it("uses execFile with GET method and does not read .env or import fs", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/ruleset-evidence.mjs"), "utf8");
    assert.match(src, /execFileAsync\("gh",\s*\["api",\s*"--method",\s*"GET"/);
    assert.equal(/\bnode:fs\b|\bdotenv\b/.test(src), false);
    assert.equal(/["']\.env/.test(src), false);
  });
});
