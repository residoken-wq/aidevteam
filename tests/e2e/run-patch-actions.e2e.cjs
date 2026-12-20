/**
 * TEST-09 (UAT-09-23) — browser E2E for PatchActions on /runs/<id>:
 * 1. Seed a fake run + run_patch_proposals row via psql.
 * 2. Step 1 (clipboard allowed): org_admin opens /runs/<id>, clicks "Sao chép patch",
 *    sees "Đã sao chép patch", and clipboard content matches seeded patch.
 * 3. Step 2 (clipboard blocked): writeText rejects and execCommand("copy") fails -> the patch <pre> is
 *    selected and "Đã chọn — nhấn Ctrl+C để sao chép" is shown; the selection equals the seeded patch.
 * 4. Step 3 (download .patch): clicks "Tải file .patch", verifies suggestedFilename() ends with ".patch"
 *    and downloaded file content matches seeded patch.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

const BASE = process.env.BASE_URL;
const RUN_ID = "d0000000-0000-4000-a000-000000000009";
const PROPOSAL_ID = "e0000000-0000-4000-a000-000000000009";
const WORKER_SLUG = "run-patch-actions-worker";
const PATCH_TEXT = "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-Old line\n+Test 01\n";

async function contextFor(browser, token) {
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
    await step("seed fake run and run_patch_proposals row via psql", async () => {
      const dbUrl = process.env.DATABASE_URL;
      assert.ok(dbUrl, "DATABASE_URL is required");

      const escapedPatch = PATCH_TEXT.replace(/'/g, "''");
      const insertSql = `
        WITH org_proj AS (
          SELECT o.id AS org_id, p.id AS project_id
            FROM orgs o
            JOIN projects p ON p.org_id = o.id
           WHERE o.slug = 'org-test-a'
             AND p.slug = 'example-project'
           LIMIT 1
        ),
        ins_task AS (
          INSERT INTO tasks (org_id, project_id, number, title, description)
          SELECT org_id, project_id, 90009, 'Test Task 09', 'Fake task for run-patch-actions E2E'
            FROM org_proj
          ON CONFLICT (project_id, number) DO NOTHING
          RETURNING id, org_id
        ),
        task_row AS (
          SELECT id, org_id FROM ins_task
          UNION ALL
          SELECT t.id, t.org_id
            FROM tasks t
            JOIN org_proj op ON op.project_id = t.project_id
           WHERE t.number = 90009
             AND NOT EXISTS (SELECT 1 FROM ins_task)
        ),
        ins_worker AS (
          INSERT INTO workers (org_id, slug, name, type, workspace_path)
          SELECT org_id, '${WORKER_SLUG}', 'Run Patch Actions Worker', 'mock', '/tmp/${WORKER_SLUG}'
            FROM org_proj
          ON CONFLICT (org_id, slug) DO NOTHING
          RETURNING id
        ),
        worker_row AS (
          SELECT id FROM ins_worker
          UNION ALL
          SELECT w.id
            FROM workers w
            JOIN org_proj op ON op.org_id = w.org_id
           WHERE w.slug = '${WORKER_SLUG}'
             AND NOT EXISTS (SELECT 1 FROM ins_worker)
        ),
        ins_run AS (
          INSERT INTO agent_runs (id, org_id, task_id, worker_id, status)
          SELECT '${RUN_ID}', t.org_id, t.id, w.id, 'SUCCEEDED'
            FROM task_row t
            CROSS JOIN worker_row w
          ON CONFLICT (id) DO NOTHING
          RETURNING id, org_id
        ),
        run_row AS (
          SELECT id, org_id FROM ins_run
          UNION ALL
          SELECT r.id, r.org_id
            FROM agent_runs r
           WHERE r.id = '${RUN_ID}'
             AND NOT EXISTS (SELECT 1 FROM ins_run)
        )
        INSERT INTO run_patch_proposals (
          id, org_id, run_id, summary, patch, touched_paths, notes, redacted
        )
        SELECT '${PROPOSAL_ID}', org_id, id,
               'Fake patch proposal for Test 01',
               E'${escapedPatch.replace(/\n/g, "\\n")}',
               ARRAY['README.md'],
               ARRAY['Fake note for E2E'],
               false
          FROM run_row
        ON CONFLICT (id) DO NOTHING;
      `;

      execFileSync("psql", ["-w", "-X", "-q", "-d", dbUrl, "-c", insertSql]);
    });

    const adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
    await adminCtx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    const adminPage = await adminCtx.newPage();

    await step("Step 1 (clipboard allowed): click 'Sao chép patch' shows 'Đã sao chép patch' and writes patch to clipboard", async () => {
      await adminPage.goto(`${BASE}/runs/${RUN_ID}`);
      await adminPage.getByRole("heading", { name: "Patch agent đề xuất" }).waitFor();

      await adminPage.getByRole("button", { name: "Sao chép patch" }).click();
      await adminPage.getByRole("status").filter({ hasText: "Đã sao chép patch" }).waitFor();

      const clipboardText = await adminPage.evaluate(() => globalThis.navigator.clipboard.readText());
      assert.equal(clipboardText, PATCH_TEXT, "Clipboard content must match seeded patch");
    });

    await step("Step 2 (clipboard blocked): patch text is selected and 'Đã chọn — nhấn Ctrl+C để sao chép' is shown", async () => {
      const blockedCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
      await blockedCtx.addInitScript(() => {
        const deny = () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"));
        if (globalThis.navigator.clipboard) {
          Object.defineProperty(globalThis.navigator.clipboard, "writeText", { value: deny, configurable: true });
        }
        globalThis.document.execCommand = () => false;
      });
      const blockedPage = await blockedCtx.newPage();
      try {
        await blockedPage.goto(`${BASE}/runs/${RUN_ID}`);
        await blockedPage.getByRole("heading", { name: "Patch agent đề xuất" }).waitFor();
        await blockedPage.getByRole("button", { name: "Sao chép patch" }).click();
        await blockedPage
          .getByRole("status")
          .filter({ hasText: "Đã chọn — nhấn Ctrl+C để sao chép" })
          .waitFor();
        const selected = await blockedPage.evaluate(() => String(globalThis.getSelection()));
        assert.equal(selected.trim(), PATCH_TEXT.trim(), "Selected text must be the seeded patch");
      } finally {
        await blockedCtx.close();
      }
    });

    await step("Step 3 (download .patch): click 'Tải file .patch' downloads .patch file with exact seeded content", async () => {
      const downloadPromise = adminPage.waitForEvent("download");
      await adminPage.getByRole("button", { name: "Tải file .patch" }).click();
      const download = await downloadPromise;

      const suggestedName = download.suggestedFilename();
      assert.ok(suggestedName.endsWith(".patch"), `Expected .patch filename, got: ${suggestedName}`);

      const filePath = await download.path();
      assert.ok(filePath, "Download path must exist");
      const content = fs.readFileSync(filePath, "utf8");
      assert.equal(content, PATCH_TEXT, "Downloaded .patch content must match seeded patch");
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  if (results.some((r) => r.startsWith("FAIL"))) {
    process.exit(1);
  }
})();
