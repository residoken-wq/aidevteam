/**
 * P3-06 AC-7 — browser E2E for task contract:
 * Maintainer saves contract, verifies prompt preview contains AC;
 * Viewer can view contract and prompt preview, but has no edit form.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";

async function contextFor(browser, token) {
  const ctx = await browser.newContext();
  await ctx.addCookies([
    {
      name: COOKIE,
      value: token,
      domain: new URL(BASE).hostname,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  return ctx;
}

(async () => {
  const browser = await chromium.launch();
  const results = [];
  const step = async (name, fn) => {
    try {
      await fn();
      results.push(`PASS  ${name}`);
    } catch (e) {
      results.push(`FAIL  ${name}: ${e.message.split("\n")[0]}`);
    }
  };

  try {
    const maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const maintPage = await maint.newPage();

    const sampleContract = {
      version: 1,
      objective: "E2E Contract Objective",
      acceptanceCriteria: [
        { id: "AC-1", text: "E2E Acceptance Criteria One" },
        { id: "AC-2", text: "E2E Acceptance Criteria Two" },
      ],
      allowedPaths: ["apps/web/**"],
      forbiddenPaths: ["docs/**"],
      testCommands: [["pnpm", "test"]],
      outOfScope: ["Out of scope item"],
      notes: "E2E test note",
    };

    // Own fixture: e2e files run in alphabetical order, so this test cannot rely on data from tasks.e2e.cjs.
    await step("maintainer creates the fixture project and task via API", async () => {
      const p = await maint.request.post(`${BASE}/api/projects`, {
        data: { slug: "contract-e2e", name: "Contract E2E" },
        headers: { Origin: BASE }, // API requires Origin === PUBLIC_BASE_URL (CSRF guard)
      });
      assert.ok(p.ok() || p.status() === 409, `create project: ${p.status()} ${await p.text()}`);
      const t = await maint.request.post(`${BASE}/api/projects/contract-e2e/tasks`, {
        data: { title: "Contract E2E task" },
        headers: { Origin: BASE },
      });
      assert.ok(t.ok(), `create task: ${t.status()} ${await t.text()}`);
    });

    await step("maintainer opens task contract page", async () => {
      await maintPage.goto(`${BASE}/projects/contract-e2e/tasks/1/contract`);
      await maintPage.getByRole("heading", { name: /Hợp đồng task #1/ }).waitFor();
    });

    await step("maintainer fills and saves contract", async () => {
      await maintPage.getByLabel("Mục tiêu").fill(sampleContract.objective);
      await maintPage.getByTestId("contract-ac-input-0").fill(sampleContract.acceptanceCriteria[0].text);
      await maintPage.getByTestId("contract-ac-add").click();
      await maintPage.getByTestId("contract-ac-input-1").fill(sampleContract.acceptanceCriteria[1].text);
      await maintPage.getByLabel("File được phép sửa").fill(sampleContract.allowedPaths.join("\n"));
      await maintPage.getByLabel("File cấm sửa").fill(sampleContract.forbiddenPaths.join("\n"));
      await maintPage.getByLabel("Lệnh test").fill(sampleContract.testCommands.map((c) => c.join(" ")).join("\n"));
      await maintPage.getByLabel("Ngoài phạm vi").fill(sampleContract.outOfScope.join("\n"));
      await maintPage.getByLabel("Ghi chú").fill(sampleContract.notes);

      await maintPage.getByRole("button", { name: "Lưu hợp đồng" }).click();
      await maintPage.waitForURL(`${BASE}/projects/contract-e2e/tasks/1`);
      await maintPage.getByTestId("dispatch-step-contract").filter({ hasText: "Chờ duyệt" }).waitFor();
      await maintPage.getByTestId("step-contract-link").click();
      await maintPage.waitForURL(`${BASE}/projects/contract-e2e/tasks/1/contract`);
    });

    await step("maintainer sees prompt preview containing AC and objective", async () => {
      // Wait for the preview to reflect the saved contract; it re-renders after the save, so reading innerText as
      // soon as the element exists could return the previous content (R-29).
      const promptPreview = maintPage.getByTestId("prompt-preview").filter({ hasText: "E2E Contract Objective" });
      await promptPreview.waitFor();
      const text = await promptPreview.innerText();
      assert.ok(text.includes("E2E Contract Objective"), "Prompt should contain objective");
      assert.ok(text.includes("AC-1"), "Prompt should contain AC-1");
      assert.ok(text.includes("E2E Acceptance Criteria One"), "Prompt should contain AC text");
    });

    const viewer = await contextFor(browser, process.env.VIEWER_TOKEN);
    const viewerPage = await viewer.newPage();

    await step("viewer opens task contract page and sees contract details", async () => {
      await viewerPage.goto(`${BASE}/projects/contract-e2e/tasks/1/contract`);
      await viewerPage.getByRole("heading", { name: /Hợp đồng task #1/ }).waitFor();
      await viewerPage.getByTestId("ac-AC-1").waitFor();
      const promptPreview = viewerPage.getByTestId("prompt-preview");
      await promptPreview.waitFor();
      const text = await promptPreview.innerText();
      assert.ok(text.includes("E2E Contract Objective"), "Viewer should see prompt preview");
    });

    await step("viewer has no edit form", async () => {
      const formCount = await viewerPage.getByRole("form", { name: "Biểu mẫu hợp đồng task" }).count();
      assert.equal(formCount, 0, "Viewer must not see edit form");
    });

    await step("P5-04: maintainer approves contract and revokes approval; viewer sees status without buttons", async () => {
      await maintPage.getByTestId("approve-contract-btn").click();
      await maintPage.getByText(/Đã duyệt bởi/).waitFor();

      await viewerPage.reload();
      await viewerPage.getByText(/Đã duyệt bởi/).waitFor();
      assert.equal(await viewerPage.getByTestId("approve-contract-btn").count(), 0);
      assert.equal(await viewerPage.getByTestId("create-github-issue-btn").count(), 0);

      await maintPage.getByTestId("revoke-approval-btn").click();
      await maintPage.getByText("Chưa được duyệt.").waitFor();
    });

    await step("UXR-21: task detail shows contract state transitions (pending -> approved -> pending after edit)", async () => {
      await maintPage.goto(`${BASE}/projects/contract-e2e/tasks/1`);
      await maintPage.getByTestId("step-contract-badge").filter({ hasText: "Chờ duyệt" }).waitFor();
      const approveLink = maintPage.getByTestId("step-contract-approve-link");
      await approveLink.waitFor();
      assert.equal(await approveLink.getAttribute("href"), "/projects/contract-e2e/contracts");
      assert.match(await approveLink.innerText(), /Duyệt ở tab Hợp đồng/);
      await approveLink.click();
      await maintPage.waitForURL(`${BASE}/projects/contract-e2e/contracts`);

      await maintPage.goto(`${BASE}/projects/contract-e2e/tasks/1/contract`);
      await maintPage.getByTestId("approve-contract-btn").click();
      await maintPage.getByText(/Đã duyệt bởi/).waitFor();
      await maintPage.goto(`${BASE}/projects/contract-e2e/tasks/1`);
      await maintPage.getByTestId("step-contract-badge").filter({ hasText: "Đã duyệt" }).waitFor();
      assert.equal(await maintPage.getByTestId("step-contract-approve-link").count(), 0);

      await maintPage.getByTestId("step-contract-link").click();
      await maintPage.waitForURL(`${BASE}/projects/contract-e2e/tasks/1/contract`);
      await maintPage.getByTestId("contract-approved-save-notice").waitFor();
      await maintPage.getByLabel("Ghi chú").fill("E2E test note edited after approval");
      await maintPage.getByRole("button", { name: "Lưu hợp đồng" }).click();
      const reapprovalConfirm = maintPage.getByTestId("save-reapproval-confirm");
      await reapprovalConfirm.waitFor();
      await reapprovalConfirm.getByRole("button", { name: "Huỷ", exact: true }).click();
      await reapprovalConfirm.waitFor({ state: "detached" });
      assert.match(maintPage.url(), /\/projects\/contract-e2e\/tasks\/1\/contract$/);

      await maintPage.getByRole("button", { name: "Lưu hợp đồng" }).click();
      await reapprovalConfirm.waitFor();
      await maintPage.getByTestId("confirm-save-reapproval-btn").click();
      await maintPage.waitForURL(`${BASE}/projects/contract-e2e/tasks/1`);
      await maintPage.getByTestId("step-contract-badge").filter({ hasText: "Chờ duyệt" }).waitFor();
      await maintPage.getByTestId("step-contract-approve-link").waitFor();
    });
  } finally {
    await browser.close();
  }

  for (const r of results) console.log(r);
  if (results.some((r) => r.startsWith("FAIL"))) process.exit(1);
})();
