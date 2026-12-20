/**
 * UXR-21 (#268) — browser E2E for remote_coding dispatch lock by task contract state:
 * - missing contract -> remote_coding disabled ("Cần hợp đồng trước"), mock enabled
 * - pending contract -> remote_coding disabled ("Hợp đồng chưa được duyệt"), mock enabled
 * - approved contract -> remote_coding enabled (never actually dispatches)
 * - contract edited after approval -> back to pending (trigger 0026) -> remote_coding disabled ("Hợp đồng chưa được duyệt")
 * Leaves neutral state: contract re-approved (not pending) and test workers archived.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const PROJ_SLUG = "remote-coding-lock-e2e";
const REMOTE_SLUG = "e2e-remote-coding-01";
const MOCK_SLUG = "e2e-mock-lock-01";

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

function makeContract(notes) {
  return {
    version: 1,
    objective: "E2E Remote Coding Lock Objective",
    acceptanceCriteria: [{ id: "AC-1", text: "E2E Remote Coding Lock AC-1" }],
    allowedPaths: ["apps/web/**"],
    forbiddenPaths: ["docs/**"],
    testCommands: [["pnpm", "test"]],
    outOfScope: ["Out of scope item"],
    notes,
  };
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

  let maint;
  try {
    maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maint.newPage();
    let taskNumber = 1;

    await step("maintainer creates fixture project, TODO task, and mock + remote_coding workers", async () => {
      const p = await maint.request.post(`${BASE}/api/projects`, {
        data: { slug: PROJ_SLUG, name: "Remote Coding Lock E2E" },
        headers: { Origin: BASE },
      });
      assert.ok(p.ok() || p.status() === 409, `create project: ${p.status()} ${await p.text()}`);

      const t = await maint.request.post(`${BASE}/api/projects/${PROJ_SLUG}/tasks`, {
        data: { title: "Remote Coding Lock E2E Task" },
        headers: { Origin: BASE },
      });
      assert.ok(t.ok(), `create task: ${t.status()} ${await t.text()}`);
      taskNumber = (await t.json()).number;

      const tr = await maint.request.post(`${BASE}/api/projects/${PROJ_SLUG}/tasks/${taskNumber}/transitions`, {
        data: { expectedFrom: "BACKLOG", to: "TODO" },
        headers: { Origin: BASE },
      });
      assert.ok(tr.ok(), `transition task to TODO: ${tr.status()} ${await tr.text()}`);

      const mw = await maint.request.post(`${BASE}/api/workers`, {
        data: {
          slug: MOCK_SLUG,
          name: "Worker Test Mock Lock 01",
          type: "mock",
          workspacePath: "/srv/e2e/mock-lock-01",
          projectSlug: PROJ_SLUG,
        },
        headers: { Origin: BASE },
      });
      assert.ok(mw.ok() || mw.status() === 409, `create mock worker: ${mw.status()} ${await mw.text()}`);

      const rw = await maint.request.post(`${BASE}/api/workers`, {
        data: {
          slug: REMOTE_SLUG,
          name: "Worker Test Remote 01",
          type: "remote_coding",
          workspacePath: "/srv/e2e/remote-coding-01",
          projectSlug: PROJ_SLUG,
        },
        headers: { Origin: BASE },
      });
      assert.ok(rw.ok() || rw.status() === 409, `create remote_coding worker: ${rw.status()} ${await rw.text()}`);
    });

    const taskUrl = `${BASE}/projects/${PROJ_SLUG}/tasks/${taskNumber}`;
    const workerSelect = () => page.locator('select[name="workerSlug"]');
    const submitBtn = () => page.getByTestId(`dispatch-submit-btn-${taskNumber}`);
    const guardReason = () => page.getByTestId(`dispatch-guard-reason-${taskNumber}`);

    await step("missing contract locks remote_coding with 'Cần hợp đồng trước' while mock stays enabled", async () => {
      await page.goto(taskUrl);
      await workerSelect().waitFor();

      await workerSelect().selectOption(REMOTE_SLUG);
      assert.equal(await submitBtn().isDisabled(), true);
      await guardReason().filter({ hasText: "Cần hợp đồng trước" }).waitFor();

      await workerSelect().selectOption(MOCK_SLUG);
      assert.equal(await submitBtn().isDisabled(), false);
      assert.equal(await guardReason().count(), 0);
    });

    await step("pending contract locks remote_coding with 'Hợp đồng chưa được duyệt' while mock stays enabled", async () => {
      const putRes = await maint.request.put(`${BASE}/api/projects/${PROJ_SLUG}/tasks/${taskNumber}/contract`, {
        data: makeContract("Initial pending contract"),
        headers: { Origin: BASE },
      });
      assert.ok(putRes.ok(), `save contract: ${putRes.status()} ${await putRes.text()}`);

      await page.reload();
      await workerSelect().waitFor();

      await workerSelect().selectOption(REMOTE_SLUG);
      assert.equal(await submitBtn().isDisabled(), true);
      await guardReason().filter({ hasText: "Hợp đồng chưa được duyệt" }).waitFor();

      await workerSelect().selectOption(MOCK_SLUG);
      assert.equal(await submitBtn().isDisabled(), false);
      assert.equal(await guardReason().count(), 0);
    });

    await step("approved contract unlocks remote_coding dispatch button without dispatching", async () => {
      const appRes = await maint.request.post(`${BASE}/api/projects/${PROJ_SLUG}/tasks/${taskNumber}/contract/approve`, {
        headers: { Origin: BASE },
      });
      assert.ok(appRes.ok(), `approve contract: ${appRes.status()} ${await appRes.text()}`);

      await page.reload();
      await workerSelect().waitFor();

      await workerSelect().selectOption(REMOTE_SLUG);
      assert.equal(await submitBtn().isDisabled(), false);
      assert.equal(await guardReason().count(), 0);
    });

    await step("editing an approved contract resets it to pending (trigger 0026) and locks remote_coding again, then re-approves", async () => {
      const editRes = await maint.request.put(`${BASE}/api/projects/${PROJ_SLUG}/tasks/${taskNumber}/contract`, {
        data: makeContract("Edited after approval"),
        headers: { Origin: BASE },
      });
      assert.ok(editRes.ok(), `edit contract: ${editRes.status()} ${await editRes.text()}`);

      await page.reload();
      await workerSelect().waitFor();

      await workerSelect().selectOption(REMOTE_SLUG);
      assert.equal(await submitBtn().isDisabled(), true);
      // Trigger 0026 clears approval when the contract changes, so the state is pending, not stale.
      await guardReason().filter({ hasText: "Hợp đồng chưa được duyệt" }).waitFor();

      // Leave contract approved so inbox.e2e.cjs does not see an unexpected pending contract.
      const reAppRes = await maint.request.post(`${BASE}/api/projects/${PROJ_SLUG}/tasks/${taskNumber}/contract/approve`, {
        headers: { Origin: BASE },
      });
      assert.ok(reAppRes.ok(), `re-approve contract: ${reAppRes.status()} ${await reAppRes.text()}`);
    });

    const viewer = await contextFor(browser, process.env.VIEWER_TOKEN);
    const vpage = await viewer.newPage();

    await step("UAT-09-21: viewer sees 'Không có quyền' in worker step and has no dispatch form", async () => {
      await vpage.goto(taskUrl);
      await vpage.getByTestId("dispatch-step-worker").filter({ hasText: "Không có quyền" }).waitFor();
      assert.equal(await vpage.getByTestId(`dispatch-submit-btn-${taskNumber}`).count(), 0);
      assert.equal(await vpage.locator('select[name="workerSlug"]').count(), 0);
    });
  } finally {
    if (maint) {
      for (const slug of [REMOTE_SLUG, MOCK_SLUG]) {
        await maint.request.post(`${BASE}/api/workers/${slug}/archive`, { headers: { Origin: BASE } }).catch(() => {});
      }
    }
    await browser.close();
  }

  for (const r of results) console.log(r);
  if (results.some((r) => r.startsWith("FAIL"))) process.exit(1);
})();
