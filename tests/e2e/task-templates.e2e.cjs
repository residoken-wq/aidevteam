/**
 * UXR-4 — browser E2E for quick task creation from template & contract copy/paste:
 * Maintainer selects "Sửa lỗi" template, enters 1 allowed path, submits ->
 * navigates to task detail page where step 1 "Hợp đồng" shows "Chờ duyệt".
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

    await step("maintainer creates the fixture project via API", async () => {
      const p = await maint.request.post(`${BASE}/api/projects`, {
        data: { slug: "task-templates-e2e", name: "Task Templates E2E" },
        headers: { Origin: BASE }, // API requires Origin === PUBLIC_BASE_URL (CSRF guard)
      });
      assert.ok(p.ok() || p.status() === 409, `create project: ${p.status()} ${await p.text()}`);
    });

    await step("maintainer creates task with Sửa lỗi template and 1 allowed path", async () => {
      await maintPage.goto(`${BASE}/projects/task-templates-e2e/tasks`);
      await maintPage.getByTestId("toggle-create-task-panel").click(); // the create form is collapsed by default (UXR-2)
      await maintPage.getByTestId("create-task-template").selectOption("bugfix");
      await maintPage.getByTestId("create-task-template-hint").waitFor();
      await maintPage.getByLabel("Tiêu đề").fill("Fix login redirect bug");
      await maintPage.getByLabel("Mô tả").fill("Redirect loops after sign in");
      await maintPage.getByTestId("create-task-allowed-paths").fill("apps/web/app/login/page.tsx");
      await maintPage.getByRole("button", { name: "Tạo task" }).click();

      await maintPage.waitForURL(`${BASE}/projects/task-templates-e2e/tasks/1`);
      await maintPage.getByTestId("dispatch-step-contract").filter({ hasText: "Chờ duyệt" }).waitFor();
    });

    await step("contract form supports paste validation and template confirmation", async () => {
      await maintPage.getByTestId("step-contract-link").click();
      await maintPage.waitForURL(`${BASE}/projects/task-templates-e2e/tasks/1/contract`);

      await maintPage.getByTestId("paste-contract-btn").click();
      await maintPage.getByTestId("paste-contract-textarea").fill("{invalid-json");
      await maintPage.getByTestId("paste-contract-apply").click();
      await maintPage.getByTestId("paste-contract-error").filter({ hasText: "Cú pháp JSON không hợp lệ" }).waitFor();
      await maintPage.getByTestId("paste-contract-close").click();

      await maintPage.getByTestId("contract-template-select").selectOption("tests");
      await maintPage.getByTestId("apply-template-btn").click();
      await maintPage.getByTestId("apply-template-confirm").waitFor();
      await maintPage.getByTestId("confirm-apply-template-btn").click();
      const ac0 = await maintPage.getByTestId("contract-ac-input-0").inputValue();
      assert.equal(ac0, "Test mới chạy được và pass");
    });

    await step("UXR-18: large-feature template status, unapplied indicator, and cancel/confirm overwrite", async () => {
      await maintPage.goto(`${BASE}/projects/task-templates-e2e/tasks`);
      await maintPage.getByTestId("toggle-create-task-panel").click();
      await maintPage.getByTestId("create-task-template").selectOption("custom");
      await maintPage.getByLabel("Tiêu đề").fill("Large feature contract E2E");
      await maintPage.getByLabel("Mô tả").fill("Testing large-feature template and warnings");
      await maintPage.getByRole("button", { name: "Tạo task" }).click();

      await maintPage.waitForURL(`${BASE}/projects/task-templates-e2e/tasks/2`);
      await maintPage.getByTestId("step-contract-link").click();
      await maintPage.waitForURL(`${BASE}/projects/task-templates-e2e/tasks/2/contract`);

      // Select "Tính năng lớn" -> unapplied indicator appears
      await maintPage.getByTestId("contract-template-select").selectOption("large-feature");
      await maintPage.getByTestId("contract-template-status").filter({ hasText: "Đang dùng: Chưa chọn mẫu" }).waitFor();
      await maintPage.getByTestId("contract-template-unapplied").filter({ hasText: "chưa áp dụng — bấm Áp dụng mẫu" }).waitFor();

      // Apply template on empty form -> fields populated, status updated, unapplied hidden
      await maintPage.getByTestId("apply-template-btn").click();
      await maintPage.getByTestId("contract-template-status").filter({ hasText: "Đang dùng: Tính năng lớn" }).waitFor();
      await maintPage.getByTestId("contract-template-unapplied").waitFor({ state: "detached" });
      assert.equal(
        await maintPage.getByTestId("contract-ac-input-0").inputValue(),
        "Ai được dùng tính năng? Người không có quyền nhận lỗi gì (có test âm)",
      );

      // Select another template when form already has data -> confirm dialog, cancel keeps content, confirm overwrites
      await maintPage.getByTestId("contract-template-select").selectOption("small-feature");
      await maintPage.getByTestId("contract-template-unapplied").waitFor();
      await maintPage.getByTestId("apply-template-btn").click();
      await maintPage.getByTestId("apply-template-confirm").waitFor();

      await maintPage.getByTestId("cancel-apply-template-btn").click();
      await maintPage.getByTestId("apply-template-confirm").waitFor({ state: "detached" });
      assert.equal(
        await maintPage.getByTestId("contract-ac-input-0").inputValue(),
        "Ai được dùng tính năng? Người không có quyền nhận lỗi gì (có test âm)",
      );
      await maintPage.getByTestId("contract-template-status").filter({ hasText: "Đang dùng: Tính năng lớn" }).waitFor();

      await maintPage.getByTestId("apply-template-btn").click();
      await maintPage.getByTestId("apply-template-confirm").waitFor();
      await maintPage.getByTestId("confirm-apply-template-btn").click();
      assert.equal(
        await maintPage.getByTestId("contract-ac-input-0").inputValue(),
        "Tính năng hoạt động như mô tả",
      );
      await maintPage.getByTestId("contract-template-status").filter({ hasText: "Đang dùng: Tính năng nhỏ" }).waitFor();
      await maintPage.getByTestId("contract-template-unapplied").waitFor({ state: "detached" });
    });

    await step("UXR-18: allowed paths placeholder and contract quality warnings", async () => {
      const allowedPathsInput = maintPage.getByLabel("File được phép sửa");
      assert.equal(
        await allowedPathsInput.getAttribute("placeholder"),
        "Ví dụ: src/visitor/** — đường dẫn theo repo của dự án",
      );

      const warningsBox = maintPage.getByTestId("contract-warnings");
      await warningsBox.waitFor();
      await warningsBox.filter({
        hasText: "Chưa giới hạn file: agent được sửa mọi file ngoài danh sách cấm.",
      }).waitFor();
      await warningsBox.filter({
        hasText: "Ít hơn 3 tiêu chí nghiệm thu: nên bổ sung tiêu chí cụ thể (trường hợp biên, lỗi, test) để agent và người review kiểm tra đầy đủ.",
      }).waitFor();
      await warningsBox.filter({
        hasText: "Có tiêu chí nghiệm thu trùng nguyên văn câu mẫu chung — hãy thay bằng tiêu chí cụ thể cho task này.",
      }).waitFor();
      await warningsBox.filter({
        hasText: "Chưa có lệnh test: nên thêm lệnh kiểm tra (vd pnpm test) để agent tự chạy xác minh.",
      }).waitFor();

      // Filling allowed paths removes empty_allowed_paths warning
      await allowedPathsInput.fill("src/visitor/**");
      await warningsBox.filter({
        hasText: "Chưa giới hạn file: agent được sửa mọi file ngoài danh sách cấm.",
      }).waitFor({ state: "detached" });

      // Filling test commands removes empty_test_commands warning
      await maintPage.getByLabel("Lệnh test").fill("pnpm test");
      await warningsBox.filter({
        hasText: "Chưa có lệnh test: nên thêm lệnh kiểm tra (vd pnpm test) để agent tự chạy xác minh.",
      }).waitFor({ state: "detached" });
    });

    await step("UAT-09-14: creating a task with large-feature template shows split hint and pre-fills 5 ACs", async () => {
      await maintPage.goto(`${BASE}/projects/task-templates-e2e/tasks`);
      await maintPage.getByTestId("toggle-create-task-panel").click();
      await maintPage.getByTestId("create-task-template").selectOption("large-feature");
      await maintPage.getByTestId("create-task-template-hint").filter({ hasText: "tách" }).waitFor();
      await maintPage.getByLabel("Tiêu đề").fill("Large feature create-task E2E");
      await maintPage.getByLabel("Mô tả").fill("Cần tách nhỏ module nếu quá lớn");
      await maintPage.getByTestId("create-task-allowed-paths").fill("src/e2e-large-feature/**");
      await maintPage.getByRole("button", { name: "Tạo task" }).click();

      await maintPage.waitForURL(/\/projects\/task-templates-e2e\/tasks\/\d+$/);
      await maintPage.getByTestId("step-contract-link").click();
      await maintPage.waitForURL(/\/projects\/task-templates-e2e\/tasks\/\d+\/contract$/);

      for (let i = 0; i < 5; i += 1) {
        const acVal = await maintPage.getByTestId(`contract-ac-input-${i}`).inputValue();
        assert.ok(acVal.length > 0, `AC-${i + 1} should be pre-filled`);
      }
    });

    await maint.close();
  } finally {
    await browser.close();
  }

  for (const r of results) console.log(r);
  if (results.some((r) => r.startsWith("FAIL"))) process.exit(1);
})();
