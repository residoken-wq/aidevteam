import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalContractSha256,
  canonicalJson,
  ISSUE_BODY_MAX_LENGTH,
  ISSUE_TITLE_MAX_LENGTH,
  renderIssueFromContract,
  sha256Hex,
  ZERO_WIDTH_SPACE,
} from "./github-issue";
import { DEFAULT_FORBIDDEN_PATHS, type TaskContract } from "./task-contract";

describe("AC-2 canonicalContractSha256 & sha256Hex", () => {
  it("matches Node crypto sha256 for empty, ASCII, and Unicode inputs", () => {
    for (const sample of ["", "hello", '{"a":1,"b":"Tiếng Việt 🚀"}']) {
      const expected = createHash("sha256").update(sample, "utf8").digest("hex");
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it("produces identical SHA-256 regardless of object key order (including nested objects)", () => {
    const contractA = {
      version: 1 as const,
      objective: "Ship feature X",
      acceptanceCriteria: [
        { id: "AC-1", text: "First criterion" },
        { id: "AC-2", text: "Second criterion" },
      ],
      allowedPaths: ["apps/api/src/**"],
      forbiddenPaths: ["dist/**"],
      testCommands: [["pnpm", "test"]],
      outOfScope: ["Deployment"],
      notes: "Notes here",
    };

    const contractB = {
      notes: "Notes here",
      outOfScope: ["Deployment"],
      testCommands: [["pnpm", "test"]],
      forbiddenPaths: ["dist/**"],
      allowedPaths: ["apps/api/src/**"],
      acceptanceCriteria: [
        { text: "First criterion", id: "AC-1" },
        { text: "Second criterion", id: "AC-2" },
      ],
      objective: "Ship feature X",
      version: 1 as const,
    };

    expect(canonicalJson(contractA)).toBe(canonicalJson(contractB));
    const hashA = canonicalContractSha256(contractA);
    const hashB = canonicalContractSha256(contractB);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it("changes hash when contract content changes", () => {
    const c1: TaskContract = {
      version: 1,
      objective: "Objective A",
      acceptanceCriteria: [{ id: "AC-1", text: "One" }],
      allowedPaths: [],
      forbiddenPaths: [],
      testCommands: [],
      outOfScope: [],
    };
    const c2: TaskContract = {
      ...c1,
      objective: "Objective B",
    };
    expect(canonicalContractSha256(c1)).not.toBe(canonicalContractSha256(c2));
  });
});

describe("AC-2 renderIssueFromContract", () => {
  const taskId = "11111111-2222-4333-8444-555555555555";
  const baseContract: TaskContract = {
    version: 1,
    objective: "Implement issue creation from approved contract",
    acceptanceCriteria: [
      { id: "AC-1", text: "Support contract approval" },
      { id: "AC-2", text: "Create GitHub issue with checklist" },
    ],
    allowedPaths: ["apps/api/src/**"],
    forbiddenPaths: ["deploy/**"],
    testCommands: [["pnpm", "test"]],
    outOfScope: ["Auto-merging PRs"],
    notes: "Follow security rules",
  };

  it("includes Task ID, Control Center link, objective, checklist ACs, security boundaries, and trailing marker", () => {
    const { title, body } = renderIssueFromContract(
      { id: taskId, number: 7, title: "Add issue generation" },
      baseContract,
      { projectSlug: "core-app", publicBaseUrl: "https://cc.example.com/" },
    );

    expect(title).toBe("[core-app#7] Add issue generation");
    expect(body).toContain(taskId);
    expect(body).toContain("https://cc.example.com/projects/core-app/tasks/7/contract");
    expect(body).toContain("Implement issue creation from approved contract");
    expect(body).toContain("- [ ] AC-1: Support contract approval");
    expect(body).toContain("- [ ] AC-2: Create GitHub issue with checklist");
    expect(body).toContain("Security Boundaries");
    expect(body).toContain("`apps/api/src/**`");
    expect(body).toContain("`deploy/**`");
    for (const d of DEFAULT_FORBIDDEN_PATHS) {
      expect(body).toContain(d);
    }
    expect(body).toContain("Auto-merging PRs");
    expect(body.trimEnd().endsWith(`<!-- aidevteam:task:${taskId} -->`)).toBe(true);
  });

  it("neutralizes @mentions and cross-repo owner/repo#123 references and escapes <script>", () => {
    const maliciousContract: TaskContract = {
      ...baseContract,
      objective: "Ping @alice and link org/repo#1 or #42 with <script>alert(1)</script>",
      acceptanceCriteria: [
        { id: "AC-1", text: "No @bob ping, no other/repo#99 ref, no <img src=x onerror=alert(1)>" },
      ],
      outOfScope: ["Touch @charlie or foo/bar#2 <!-- injected -->"],
      notes: "Extra <script>evil()</script> @dave",
    };

    const { title, body } = renderIssueFromContract(
      { id: taskId, number: 3, title: "Title <script>x</script> @alice org/repo#1" },
      maliciousContract,
      { projectSlug: "proj", publicBaseUrl: "https://cc.example.com" },
    );

    expect(title).not.toContain("@alice");
    expect(title).toContain(`@${ZERO_WIDTH_SPACE}alice`);
    expect(title).not.toContain("org/repo#1");
    expect(title).toContain(`org/repo#${ZERO_WIDTH_SPACE}1`);
    expect(title).not.toContain("<script>");
    expect(title).toContain("&lt;script&gt;");

    expect(body).not.toContain("@alice");
    expect(body).not.toContain("@bob");
    expect(body).not.toContain("@charlie");
    expect(body).not.toContain("@dave");
    expect(body).toContain(`@${ZERO_WIDTH_SPACE}alice`);

    expect(body).not.toContain("org/repo#1");
    expect(body).not.toContain("other/repo#99");
    expect(body).not.toContain("foo/bar#2");
    expect(body).toContain(`org/repo#${ZERO_WIDTH_SPACE}1`);

    expect(body).not.toContain("<script>");
    expect(body).not.toContain("<img");
    expect(body).not.toContain("<!-- injected -->");
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    // Only the trailing task marker HTML comment exists
    expect(body.trimEnd().endsWith(`<!-- aidevteam:task:${taskId} -->`)).toBe(true);
  });

  it("truncates title > 256 chars and body > 60000 chars with markers while preserving trailing task marker", () => {
    const longTitle = "T".repeat(300);
    const longCriteria = Array.from({ length: 30 }, (_, i) => ({
      id: `AC-${i + 1}`,
      text: "C".repeat(490),
    }));
    const longContract: TaskContract = {
      ...baseContract,
      objective: "O".repeat(2000),
      acceptanceCriteria: longCriteria,
      allowedPaths: Array.from({ length: 50 }, (_, i) => `src/very/long/module/path/segment/file_${i}_${"x".repeat(400)}.ts`),
      forbiddenPaths: Array.from({ length: 50 }, (_, i) => `dist/very/long/module/path/segment/file_${i}_${"y".repeat(400)}.ts`),
      outOfScope: Array.from({ length: 20 }, () => "Z".repeat(290)),
      notes: "N".repeat(2000),
    };

    const { title, body } = renderIssueFromContract(
      { id: taskId, number: 99, title: longTitle },
      longContract,
      { projectSlug: "long-proj", publicBaseUrl: "https://cc.example.com" },
    );

    expect(title.length).toBe(ISSUE_TITLE_MAX_LENGTH);
    expect(title.endsWith("...")).toBe(true);

    expect(body.length).toBeLessThanOrEqual(ISSUE_BODY_MAX_LENGTH);
    expect(body).toContain("...[truncated]");
    expect(body.trimEnd().endsWith(`<!-- aidevteam:task:${taskId} -->`)).toBe(true);
  });
});
