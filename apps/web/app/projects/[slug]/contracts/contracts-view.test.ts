import fs from "node:fs";
import path from "node:path";
import type { ProjectContractSummary, ProjectContractsResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/proj-a/contracts",
}));

import { sendJson } from "../../../../lib/api-errors";
import { ProjectTabs } from "../project-tabs";
import { ContractsView } from "./contracts-view";

const sampleItem: ProjectContractSummary = {
  number: 7,
  title: "Add contracts tab",
  taskStatus: "TODO",
  contractState: "pending",
  contractSha256: "a".repeat(64),
  objective: "Allow quick review of task contracts",
  acceptanceCriteria: [
    { id: "AC-1", text: "Tính năng hoạt động như mô tả" },
    { id: "AC-2", text: "Display full acceptance criteria" },
  ],
  allowedPaths: [],
  forbiddenPaths: ["deploy/**"],
  testCommands: [],
  approvedAt: null,
  approvedByGithubLogin: null,
  updatedAt: "2026-12-19T00:00:00.000Z",
};

const initialResponse: ProjectContractsResponse = {
  items: [sampleItem],
  nextCursor: null,
  counts: {
    pending: 1,
    approved: 0,
    stale: 0,
    missing: 0,
    all: 1,
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Contracts tab & ContractsView (UXR-17)", () => {
  it("does not use dangerouslySetInnerHTML, innerHTML, or static inline styles", () => {
    const code = fs.readFileSync(path.resolve(__dirname, "./contracts-view.tsx"), "utf-8");
    expect(code).not.toContain("dangerouslySetInnerHTML");
    expect(code).not.toContain(".innerHTML");
    expect(code).not.toContain("style={{");
  });

  it("renders Hợp đồng tab between Task and Kế hoạch when canReadTasks is true", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectTabs, {
        slug: "proj-a",
        canReadTasks: true,
        canReadWorkers: false,
        canAssign: false,
      }),
    );
    const taskIdx = html.indexOf('data-testid="project-tab-tasks"');
    const contractsIdx = html.indexOf('data-testid="project-tab-contracts"');
    const planningIdx = html.indexOf('data-testid="project-tab-planning"');
    expect(taskIdx).toBeGreaterThan(-1);
    expect(contractsIdx).toBeGreaterThan(taskIdx);
    expect(planningIdx).toBeGreaterThan(contractsIdx);
    expect(html).toContain("Hợp đồng");
    expect(html).toContain('aria-current="page"');
  });

  it("hides Hợp đồng tab when canReadTasks is false", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectTabs, {
        slug: "proj-a",
        canReadTasks: false,
        canReadWorkers: false,
        canAssign: false,
      }),
    );
    expect(html).not.toContain('data-testid="project-tab-contracts"');
  });

  it("renders contract card with full ACs, warnings, and Approve button for writer", () => {
    const html = renderToStaticMarkup(
      createElement(ContractsView, {
        slug: "proj-a",
        initial: initialResponse,
        initialStatus: "pending",
        canApprove: true,
      }),
    );

    expect(html).toContain("#7 — Add contracts tab");
    expect(html).toContain("/projects/proj-a/tasks/7");
    expect(html).toContain("Allow quick review of task contracts");
    expect(html).toContain("AC-1");
    expect(html).toContain("Tính năng hoạt động như mô tả");
    expect(html).toContain("AC-2");
    expect(html).toContain("Display full acceptance criteria");
    expect(html).toContain('data-testid="contract-warnings-7"');
    expect(html).toContain('data-testid="approve-btn-7"');
    expect(html).not.toContain('data-testid="revoke-btn-7"');
  });

  it("hides Approve and Revoke buttons for viewer (canApprove=false)", () => {
    const html = renderToStaticMarkup(
      createElement(ContractsView, {
        slug: "proj-a",
        initial: {
          ...initialResponse,
          items: [{ ...sampleItem, contractState: "approved", approvedAt: "2026-12-19T01:00:00.000Z" }],
        },
        initialStatus: "approved",
        canApprove: false,
      }),
    );

    expect(html).not.toContain('data-testid="approve-btn-7"');
    expect(html).not.toContain('data-testid="revoke-btn-7"');
  });

  it("formats approvedAt using the provided org timezone", () => {
    const htmlUtc = renderToStaticMarkup(
      createElement(ContractsView, {
        slug: "proj-a",
        initial: {
          ...initialResponse,
          items: [{ ...sampleItem, contractState: "approved", approvedAt: "2026-11-30T17:30:00.000Z" }],
        },
        initialStatus: "approved",
        canApprove: false,
        timezone: "UTC",
      }),
    );

    expect(htmlUtc).toContain("30/11/2026");
  });

  it("renders empty state guidance when list is empty", () => {
    const html = renderToStaticMarkup(
      createElement(ContractsView, {
        slug: "proj-a",
        initial: {
          items: [],
          nextCursor: null,
          counts: { pending: 0, approved: 0, stale: 0, missing: 0, all: 0 },
        },
        initialStatus: "pending",
        canApprove: true,
      }),
    );

    expect(html).toContain("Chưa có hợp đồng phù hợp");
    expect(html).toContain("Không có hợp đồng nào đang chờ duyệt");
  });

  it("maps 409 contract_changed to the exact Vietnamese reload message", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ statusCode: 409, message: "contract_changed" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await sendJson("POST", "/api/projects/proj-a/tasks/7/contract/approve", {
      expectedSha256: "a".repeat(64),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(409);
      expect(res.code).toBe("contract_changed");
      expect(res.error).toBe("Hợp đồng vừa thay đổi, tải lại để xem bản mới");
    }
  });
});
