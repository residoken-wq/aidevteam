/**
 * UXR-17 — browser E2E for project Contracts tab (/projects/[slug]/contracts):
 * - maintainer/org_admin opens Contracts tab, sees pending contract and missing contract;
 * - approves contract from tab -> status transitions to approved;
 * - updates contract via API after approval -> approval is reset by DB trigger (0026), tab shows pending;
 * - viewer sees contract list without approve/revoke buttons;
 * - unassigned project_member gets 404 on both page and API.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const SLUG = "contracts-tab-e2e";

async function contextFor(browser, token) {
  assert.ok(token, "session token env var is missing");
  const ctx = await browser.newContext();
  await ctx.addCookies([
    {
      name: "__Host-cc_session",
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
      results.push(`FAIL  ${name}: ${e.message.split("\n").filter(Boolean).slice(0, 4).join(" | ")}`);
    }
  };

  try {
    const maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maint.newPage();

    const sampleContract = {
      version: 1,
      objective: "E2E Project Contracts Tab Objective",
      acceptanceCriteria: [
        { id: "AC-1", text: "E2E Acceptance Criteria One" },
      ],
      allowedPaths: ["apps/web/**"],
      forbiddenPaths: ["docs/**"],
      testCommands: [["pnpm", "test"]],
      outOfScope: ["Out of scope item"],
      notes: "E2E test note",
    };

    await step("maintainer creates fixture project, task #1 with contract, and task #2 without contract via API", async () => {
      const p = await maint.request.post(`${BASE}/api/projects`, {
        data: { slug: SLUG, name: "Contracts Tab E2E" },
        headers: { Origin: BASE },
      });
      assert.ok(p.ok() || p.status() === 409, `create project: ${p.status()} ${await p.text()}`);

      const t1 = await maint.request.post(`${BASE}/api/projects/${SLUG}/tasks`, {
        data: { title: "Task with pending contract" },
        headers: { Origin: BASE },
      });
      assert.ok(t1.ok(), `create task 1: ${t1.status()} ${await t1.text()}`);

      const t2 = await maint.request.post(`${BASE}/api/projects/${SLUG}/tasks`, {
        data: { title: "Task without contract" },
        headers: { Origin: BASE },
      });
      assert.ok(t2.ok(), `create task 2: ${t2.status()} ${await t2.text()}`);

      const putRes = await maint.request.put(`${BASE}/api/projects/${SLUG}/tasks/1/contract`, {
        data: sampleContract,
        headers: { Origin: BASE },
      });
      assert.ok(putRes.ok(), `put contract 1: ${putRes.status()} ${await putRes.text()}`);
    });

    await step("maintainer opens Contracts tab and sees pending and missing contracts", async () => {
      await page.goto(`${BASE}/projects/${SLUG}/tasks`);
      await page.getByRole("link", { name: "Hợp đồng", exact: true }).click();
      await page.waitForURL(`${BASE}/projects/${SLUG}/contracts`);
      await page.getByRole("heading", { name: /Hợp đồng — Contracts Tab E2E/ }).waitFor();

      await page.getByTestId("contract-card-1").waitFor();
      assert.equal((await page.getByTestId("contract-state-1").innerText()).trim(), "Chờ duyệt");
      assert.equal(await page.getByTestId("contract-card-2").count(), 0);
      assert.match(await page.getByTestId("contracts-filter-pending").innerText(), /\(1\)/);
      assert.match(await page.getByTestId("contracts-filter-missing").innerText(), /\(1\)/);
      assert.match(await page.getByTestId("contracts-filter-all").innerText(), /\(2\)/);

      await page.getByTestId("contracts-filter-missing").click();
      await page.getByTestId("contract-card-2").waitFor();
      assert.equal((await page.getByTestId("contract-state-2").innerText()).trim(), "Chưa có hợp đồng");
    });

    await step("maintainer approves contract from tab and sees approved state", async () => {
      await page.getByTestId("contracts-filter-pending").click();
      await page.getByTestId("contract-card-1").waitFor();
      await page.getByTestId("approve-btn-1").click();
      await page.getByTestId("contracts-status").filter({ hasText: "Đã duyệt hợp đồng task #1." }).waitFor();

      await page.getByTestId("contracts-filter-approved").click();
      await page.getByTestId("contract-card-1").waitFor();
      assert.equal((await page.getByTestId("contract-state-1").innerText()).trim(), "Đã duyệt");
    });

    await step("updating contract via API after approval resets it to pending (DB trigger 0026), never stale", async () => {
      const putRes = await maint.request.put(`${BASE}/api/projects/${SLUG}/tasks/1/contract`, {
        data: { ...sampleContract, objective: "E2E Updated Contract Objective" },
        headers: { Origin: BASE },
      });
      assert.ok(putRes.ok(), `update contract 1: ${putRes.status()} ${await putRes.text()}`);

      const listRes = await maint.request.get(`${BASE}/api/projects/${SLUG}/contracts?status=all&limit=50`);
      assert.ok(listRes.ok(), `list contracts: ${listRes.status()}`);
      const listed = (await listRes.json()).items.find((i) => i.number === 1);
      assert.equal(listed && listed.contractState, "pending", `API state of task #1: ${JSON.stringify(listed)}`);
      assert.equal(listed.approvedAt, null);

      // Reload from the server: the tab's client-side list does not know about the API update.
      await page.goto(`${BASE}/projects/${SLUG}/contracts?status=pending`);
      await page.getByTestId("contract-card-1").waitFor();
      assert.equal((await page.getByTestId("contract-state-1").innerText()).trim(), "Chờ duyệt");
      assert.match(await page.getByTestId("contracts-filter-stale").innerText(), /\(0\)/);
      assert.match(await page.getByTestId("contracts-filter-approved").innerText(), /\(0\)/);
    });

    await step("UAT-09-11: approving a stale contract in an unrefreshed tab shows conflict message and reloads", async () => {
      const putRes = await maint.request.put(`${BASE}/api/projects/${SLUG}/tasks/1/contract`, {
        data: { ...sampleContract, objective: "E2E Stale Tab Objective" },
        headers: { Origin: BASE },
      });
      assert.ok(putRes.ok(), `update contract 1 for stale test: ${putRes.status()} ${await putRes.text()}`);

      await page.getByTestId("approve-btn-1").click();
      await page.getByTestId("contracts-error").filter({ hasText: "Hợp đồng vừa thay đổi, tải lại để xem bản mới" }).waitFor();
      await page.getByTestId("contract-card-1").waitFor();
      assert.equal((await page.getByTestId("contract-state-1").innerText()).trim(), "Chờ duyệt");
    });

    const viewer = await contextFor(browser, process.env.VIEWER_TOKEN);
    const viewerPage = await viewer.newPage();

    await step("viewer sees contracts list without approve or revoke buttons", async () => {
      await viewerPage.goto(`${BASE}/projects/${SLUG}/contracts?status=all`);
      await viewerPage.getByRole("heading", { name: /Hợp đồng — Contracts Tab E2E/ }).waitFor();
      await viewerPage.getByTestId("contract-card-1").waitFor();
      await viewerPage.getByTestId("contract-card-2").waitFor();
      assert.equal(await viewerPage.getByTestId("approve-btn-1").count(), 0);
      assert.equal(await viewerPage.getByTestId("revoke-btn-1").count(), 0);
      assert.equal(await viewerPage.getByTestId("contracts-list").locator("button").count(), 0);
    });

    const pm = await contextFor(browser, process.env.PM_TOKEN);
    const pmPage = await pm.newPage();

    await step("unassigned project_member gets 404 on contracts page and API", async () => {
      const pageRes = await pmPage.goto(`${BASE}/projects/${SLUG}/contracts`);
      assert.equal(pageRes.status(), 404);
      assert.equal(await pmPage.getByTestId("contract-card-1").count(), 0);

      const apiRes = await pm.request.get(`${BASE}/api/projects/${SLUG}/contracts`);
      assert.equal(apiRes.status(), 404);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
