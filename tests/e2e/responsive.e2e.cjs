/**
 * UX-01 — Browser E2E for responsive desktop (1440x900) and mobile (390x844).
 * Checks all main authenticated routes for:
 * - No horizontal overflow (scrollWidth <= innerWidth + 1)
 * - Mobile: ☰ toggle button visible, drawer opens with nav links, focus trap, Esc closes & restores aria-expanded/focus
 * - Desktop: sidebar visible, ☰ toggle button hidden
 * - Every <table> is wrapped inside .table-wrap with tabindex="0", role="region", aria-label
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";

const ROUTES = [
  "/dashboard",
  "/inbox",
  "/projects",
  "/tasks",
  "/runs",
  "/approvals",
  "/agents/monitor",
  "/metrics",
  "/usage",
  "/members",
  "/provider-accounts",
  "/workers",
];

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

async function assertRouteLayout(page, route) {
  await page.goto(`${BASE}${route}`);
  await page.locator("h1").waitFor();

  const check = await page.evaluate(() => {
    const doc = globalThis.document;
    const win = globalThis.window;
    const overflow = doc.documentElement.scrollWidth > win.innerWidth + 1;

    // React streaming parks out-of-order table rows in <table hidden> placeholders; they are not rendered tables.
    const tables = Array.from(doc.querySelectorAll("table:not([hidden])"));
    const unwrappedTables = [];
    for (const t of tables) {
      const wrap = t.closest(".table-wrap");
      if (
        !wrap ||
        wrap.getAttribute("tabindex") !== "0" ||
        wrap.getAttribute("role") !== "region" ||
        !wrap.getAttribute("aria-label")?.trim()
      ) {
        unwrappedTables.push(t.outerHTML.slice(0, 120));
      }
    }

    return {
      scrollWidth: doc.documentElement.scrollWidth,
      innerWidth: win.innerWidth,
      overflow,
      tableCount: tables.length,
      unwrappedTables,
    };
  });

  assert.equal(
    check.overflow,
    false,
    `Horizontal overflow on ${route} at ${check.innerWidth}px: scrollWidth=${check.scrollWidth}`,
  );
  assert.equal(
    check.unwrappedTables.length,
    0,
    `Tables missing valid .table-wrap on ${route}: ${JSON.stringify(check.unwrappedTables)}`,
  );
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
    const adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
    const page = await adminCtx.newPage();
    page.on("dialog", (d) => d.accept());

    await step("desktop 1440x900: sidebar visible, hamburger hidden, all routes no overflow & tables wrapped", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${BASE}/dashboard`);
      await page.locator("h1").waitFor();

      const sidebar = page.locator("#app-sidebar-nav");
      assert.equal(await sidebar.isVisible(), true, "Desktop sidebar must be visible");

      const toggleBtn = page.getByTestId("mobile-nav-toggle");
      assert.equal(await toggleBtn.isVisible(), false, "Desktop hamburger button must be hidden");

      for (const route of ROUTES) {
        await assertRouteLayout(page, route);
      }
    });

    await step("mobile 390x844: drawer toggle, nav links, focus trap, Esc close, body scroll lock", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${BASE}/dashboard`);
      await page.locator("h1").waitFor();

      const toggleBtn = page.getByTestId("mobile-nav-toggle");
      assert.equal(await toggleBtn.isVisible(), true, "Mobile hamburger button must be visible");
      assert.equal(await toggleBtn.getAttribute("aria-expanded"), "false");
      assert.equal(await toggleBtn.getAttribute("aria-controls"), "app-sidebar-nav");

      // Open drawer
      await toggleBtn.click();
      assert.equal(await toggleBtn.getAttribute("aria-expanded"), "true");

      const navMain = page.getByRole("navigation", { name: "Điều hướng chính" });
      await navMain.getByRole("link", { name: "Dự án" }).waitFor({ state: "visible" });

      const bodyOverflow = await page.evaluate(() => globalThis.getComputedStyle(globalThis.document.body).overflow);
      assert.equal(bodyOverflow, "hidden", "Body scroll must be locked when mobile drawer is open");

      // Focus trap: Tab multiple times and verify active element remains inside #app-sidebar-nav
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press("Tab");
        const insideDrawer = await page.evaluate(() => {
          const sidebar = globalThis.document.getElementById("app-sidebar-nav");
          return Boolean(sidebar && sidebar.contains(globalThis.document.activeElement));
        });
        assert.equal(insideDrawer, true, `Tab ${i + 1} escaped mobile drawer focus trap`);
      }

      // Esc closes drawer and returns focus to toggle button
      await page.keyboard.press("Escape");
      assert.equal(await toggleBtn.getAttribute("aria-expanded"), "false");
      assert.equal(
        await navMain.getByRole("link", { name: "Dự án" }).isVisible(),
        false,
        "Nav link must be hidden after closing drawer",
      );

      const focusedToggle = await page.evaluate(() => {
        return globalThis.document.activeElement?.getAttribute("data-testid") === "mobile-nav-toggle";
      });
      assert.equal(focusedToggle, true, "Focus must return to hamburger button on Esc");
    });

    await step("mobile 390x844: all main routes no horizontal overflow and tables wrapped", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      for (const route of ROUTES) {
        await assertRouteLayout(page, route);
      }
    });

    await step("UX-02 mobile 375x812: bottom nav visible, sidebar hidden, no horizontal overflow", async () => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(`${BASE}/dashboard`);
      await page.locator("h1").waitFor();

      const bottomNav = page.getByTestId("mobile-bottom-nav");
      assert.equal(await bottomNav.isVisible(), true, "Mobile bottom nav must be visible at 375x812");
      await bottomNav.getByRole("link", { name: "Tổng quan" }).waitFor();
      await bottomNav.getByRole("link", { name: "Việc chờ tôi" }).waitFor();
      await bottomNav.getByRole("link", { name: "Dự án" }).waitFor();
      await bottomNav.getByRole("link", { name: "Lượt chạy" }).waitFor();

      const sidebar = page.locator("#app-sidebar-nav");
      assert.equal(await sidebar.isVisible(), false, "Sidebar must be hidden by default at 375x812");

      const noOverflow = await page.evaluate(() => {
        return globalThis.document.scrollingElement.scrollWidth <= globalThis.window.innerWidth;
      });
      assert.equal(noOverflow, true, "Must not overflow horizontally at 375x812");

      // Clicking "Thêm" in bottom nav opens drawer
      await page.getByTestId("mobile-bottom-nav-more").click();
      assert.equal(await sidebar.isVisible(), true, "Drawer must open when clicking bottom nav 'Thêm'");
      await page.keyboard.press("Escape");
    });

    await step("UX-02 desktop 1280x800: sidebar visible, bottom nav hidden", async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${BASE}/dashboard`);
      await page.locator("h1").waitFor();

      const sidebar = page.locator("#app-sidebar-nav");
      assert.equal(await sidebar.isVisible(), true, "Sidebar must be visible at 1280x800");

      const bottomNav = page.getByTestId("mobile-bottom-nav");
      assert.equal(await bottomNav.isVisible(), false, "Mobile bottom nav must be hidden at 1280x800");
    });

    await step("UX-03 mobile 375x812: responsive tables render as cards without duplicate testIds and kanban scrolls cleanly", async () => {
      await page.setViewportSize({ width: 375, height: 812 });
      const listRoutes = ["/projects", "/tasks", "/runs", "/members"];
      for (const route of listRoutes) {
        await assertRouteLayout(page, route);
        const cardCheck = await page.evaluate(() => {
          const doc = globalThis.document;
          const legacyDual = doc.querySelectorAll(".table-desktop-only, .mobile-card-list").length;
          const responsiveWraps = Array.from(doc.querySelectorAll(".table-wrap-responsive"));
          const allCardsFlex = responsiveWraps.every((wrap) => {
            const row = wrap.querySelector("tbody tr");
            return !row || globalThis.getComputedStyle(row).display === "flex";
          });
          const testIds = Array.from(doc.querySelectorAll("[data-testid]")).map((el) =>
            el.getAttribute("data-testid"),
          );
          const duplicateTestIds = testIds.filter((id, idx) => testIds.indexOf(id) !== idx);
          return {
            legacyDual,
            responsiveWrapCount: responsiveWraps.length,
            allCardsFlex,
            duplicateTestIds,
          };
        });
        assert.equal(cardCheck.legacyDual, 0, `Dual table/card markup must not exist on ${route}`);
        assert.equal(
          cardCheck.duplicateTestIds.length,
          0,
          `Duplicate data-testid on ${route}: ${JSON.stringify(cardCheck.duplicateTestIds)}`,
        );
        if (cardCheck.responsiveWrapCount > 0) {
          assert.equal(cardCheck.allCardsFlex, true, `Responsive table rows must render as flex cards on ${route}`);
        }
      }

      // Check Kanban board at 375x812 if a project link is available
      await page.goto(`${BASE}/projects`);
      await page.locator("h1").waitFor();
      const firstProjectLink = page.locator('table tbody a[href^="/projects/"]').first();
      if ((await firstProjectLink.count()) > 0) {
        await firstProjectLink.click();
        await page.getByTestId("project-setup-checklist").waitFor();
        await page.getByTestId("project-tab-tasks").click();
        await page.getByTestId("kanban-board-container").waitFor();
        const kanbanCheck = await page.evaluate(() => {
          const doc = globalThis.document;
          const win = globalThis.window;
          const overflow = doc.scrollingElement.scrollWidth > win.innerWidth + 1;
          const col = doc.querySelector(".kanban-col");
          const snap = col ? globalThis.getComputedStyle(col).scrollSnapAlign : "";
          return { overflow, snap };
        });
        assert.equal(kanbanCheck.overflow, false, "Kanban page must not overflow horizontally at 375x812");
        assert.equal(kanbanCheck.snap, "start", "Kanban columns must use scroll-snap-align: start on mobile");
      }
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
