/**
 * MO-09B — Browser E2E for org display timezone:
 * - Reads current org timezone via admin-cli (`org timezone show`).
 * - Creates a fake project & task on org-test-a and verifies timestamps on task detail
 *   (`/projects/:slug/tasks/1`), `/budgets`, and `/metrics` match the initial timezone.
 * - Switches org timezone via admin-cli (`org timezone set`), reloads those pages, and asserts
 *   displayed timestamps and timezone labels update to the new timezone.
 * - Restores the original org timezone at the end (and in `finally`) and verifies restoration.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const BASE = process.env.BASE_URL;
const ADMIN_CLI = path.resolve(__dirname, "../../packages/db/dist/admin-cli.js");
const ORG_SLUG = "org-test-a";

function runAdminCli(args) {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required");
  return execFileSync("node", [ADMIN_CLI, ...args], {
    env: process.env,
    encoding: "utf8",
  }).trim();
}

function getOrgTimezone(orgSlug) {
  const out = runAdminCli(["org", "timezone", "show", orgSlug]);
  const m = out.match(/timezone=([^\s]+)/);
  assert.ok(m && m[1], `Could not parse timezone from output: ${out}`);
  return m[1];
}

function setOrgTimezone(orgSlug, timezone) {
  const out = runAdminCli(["org", "timezone", "set", orgSlug, timezone]);
  assert.ok(out.includes(`timezone=${timezone}`), `Failed to set timezone: ${out}`);
}

function formatViInTz(iso, timezone) {
  return new Date(iso).toLocaleString("vi-VN", { timeZone: timezone });
}

function expectedTzLabel(timezone, iso) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    timeZoneName: "shortOffset",
  }).formatToParts(new Date(iso));
  const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  if (raw === "GMT" || raw === "GMT+0" || raw === "GMT-0") return "UTC";
  return raw.replace(/^GMT/, "UTC");
}

async function contextFor(browser, token) {
  assert.ok(token, "session token is missing");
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
  assert.ok(BASE, "BASE_URL is required");
  const originalTz = getOrgTimezone(ORG_SLUG);
  const targetTz = originalTz === "UTC" ? "Asia/Tokyo" : "UTC";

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

  const projSlug = `tz-proj-${Date.now().toString(36)}`;
  let taskDetailUrl = "";
  let activityIso = "";

  try {
    const maintCtx = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maintCtx.newPage();

    await step("creates fake project and task and reads initial timestamp in original timezone", async () => {
      await page.goto(`${BASE}/projects`);
      await page.getByLabel("Mã (slug)").fill(projSlug);
      await page.getByLabel("Tên").fill("Timezone E2E Project");
      await page.getByRole("button", { name: "Tạo dự án" }).click();
      await page.getByRole("link", { name: projSlug }).first().waitFor();

      await page.goto(`${BASE}/projects/${projSlug}/tasks`);
      await page.getByTestId("toggle-create-task-panel").click();
      const form = page.getByRole("form", { name: "Tạo task" });
      await form.getByLabel("Tiêu đề").fill("Timezone check task");
      await form.getByRole("button", { name: "Tạo task" }).click();
      await page.waitForURL(new RegExp(`/projects/${projSlug}/tasks/\\d+`));
      taskDetailUrl = page.url();

      const timeEl = page.getByTestId("activity-item-0").locator("time");
      await timeEl.waitFor();
      activityIso = (await timeEl.getAttribute("datetime")) ?? "";
      assert.ok(activityIso, "Missing datetime attribute on task activity timestamp");

      const rendered = ((await timeEl.textContent()) ?? "").trim();
      const expectedOriginal = formatViInTz(activityIso, originalTz);
      assert.equal(rendered, expectedOriginal, `Expected ${expectedOriginal} in ${originalTz}, got ${rendered}`);

      await page.goto(`${BASE}/budgets`);
      const meta = ((await page.getByTestId("budgets-period-meta").textContent()) ?? "").trim();
      assert.ok(meta.includes(`(${originalTz})`), `Expected (${originalTz}) in budgets meta, got: ${meta}`);
    });

    await step("changes org timezone via admin-cli and verifies updated timestamps on task detail, /budgets, and /metrics", async () => {
      setOrgTimezone(ORG_SLUG, targetTz);

      // 1. Task detail page activity timestamp
      await page.goto(taskDetailUrl);
      const timeEl = page.getByTestId("activity-item-0").locator("time");
      await timeEl.waitFor();
      const renderedNew = ((await timeEl.textContent()) ?? "").trim();
      const expectedNew = formatViInTz(activityIso, targetTz);
      const expectedOld = formatViInTz(activityIso, originalTz);
      assert.equal(renderedNew, expectedNew, `Expected ${expectedNew} in ${targetTz}, got ${renderedNew}`);
      assert.notEqual(renderedNew, expectedOld, "Displayed timestamp did not change after timezone update");

      // 2. /budgets page timezone label and generatedAt formatting
      await page.goto(`${BASE}/budgets`);
      const budgetsMeta = ((await page.getByTestId("budgets-period-meta").textContent()) ?? "").trim();
      assert.ok(budgetsMeta.includes(`(${targetTz})`), `Expected (${targetTz}) in budgets meta, got: ${budgetsMeta}`);

      // 3. /metrics page generated_at formatted in targetTz
      await page.goto(`${BASE}/metrics`);
      const metricsText = ((await page.getByTestId("metrics-generated-at").textContent()) ?? "").trim();
      const isoMatch = metricsText.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
      assert.ok(isoMatch, `Expected UTC ISO timestamp in metrics-generated-at, got: ${metricsText}`);
      const expectedMetricsLocal = formatViInTz(isoMatch[0], targetTz);
      const expectedMetricsLabel = expectedTzLabel(targetTz, isoMatch[0]);
      assert.ok(
        metricsText.includes(`${isoMatch[0]} (${expectedMetricsLocal} ${expectedMetricsLabel})`),
        `Expected ${isoMatch[0]} (${expectedMetricsLocal} ${expectedMetricsLabel}), got: ${metricsText}`,
      );
    });

    await step("restores original org timezone and confirms UI reverts", async () => {
      setOrgTimezone(ORG_SLUG, originalTz);
      assert.equal(getOrgTimezone(ORG_SLUG), originalTz);

      await page.goto(taskDetailUrl);
      const timeEl = page.getByTestId("activity-item-0").locator("time");
      await timeEl.waitFor();
      const renderedRestored = ((await timeEl.textContent()) ?? "").trim();
      assert.equal(renderedRestored, formatViInTz(activityIso, originalTz));

      await page.goto(`${BASE}/budgets`);
      const metaRestored = ((await page.getByTestId("budgets-period-meta").textContent()) ?? "").trim();
      assert.ok(metaRestored.includes(`(${originalTz})`), `Expected (${originalTz}) after restore, got: ${metaRestored}`);
    });
  } finally {
    try {
      setOrgTimezone(ORG_SLUG, originalTz);
    } catch (err) {
      console.error("Failed to restore org timezone in finally:", err);
    }
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
