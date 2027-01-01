import type { Run, RunPatchProposal } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { RunDetail } from "./run-detail";

const baseRun: Run = {
  id: "a0000000-0000-4000-a000-000000000001",
  projectSlug: "test-proj",
  taskNumber: 1,
  workerSlug: "mock-w",
  status: "QUEUED",
  attempt: 1,
  queuedAt: "2026-11-30T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  outputSummary: null,
  log: null,
  errorCode: null,
  retryOf: null,
  retryCount: 0,
  deadLetteredAt: null,
  deadLetterReason: null,
};

describe("RunDetail component (AC-8)", () => {
  it("renders base run without retry or dead letter messages", () => {
    const html = renderToStaticMarkup(createElement(RunDetail, { run: baseRun, canCancel: false }));
    expect(html).not.toContain("Lần thử lại");
    expect(html).not.toContain("Đã ngừng thử lại");
  });

  it("shows auto-refresh only while the run is active (P4-07B)", () => {
    const render = (run: Run) => renderToStaticMarkup(createElement(RunDetail, { run, canCancel: false }));
    expect(render(baseRun)).toContain("Tự cập nhật mỗi 5 giây");
    expect(render({ ...baseRun, status: "RUNNING" })).toContain("Tự cập nhật mỗi 5 giây");
    expect(render({ ...baseRun, status: "RUNNING", executionMode: "assisted" })).toContain("Tự cập nhật mỗi 15 giây");
    for (const status of ["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"] as const) {
      expect(render({ ...baseRun, status })).not.toContain("run-auto-refresh");
    }
  });

  it("renders retry info with link to previous run when retryOf is present", () => {
    const retriedRun: Run = {
      ...baseRun,
      attempt: 2,
      retryOf: "b0000000-0000-4000-a000-000000000002",
      retryCount: 1,
    };
    const html = renderToStaticMarkup(createElement(RunDetail, { run: retriedRun, canCancel: false }));
    expect(html).toContain("Lần thử lại thứ 1");
    expect(html).toContain('href="/runs/b0000000-0000-4000-a000-000000000002"');
  });

  it("renders dead letter message for max_retries", () => {
    const deadLetteredRun: Run = {
      ...baseRun,
      status: "FAILED",
      deadLetteredAt: "2026-11-30T10:05:00.000Z",
      deadLetterReason: "max_retries",
    };
    const html = renderToStaticMarkup(createElement(RunDetail, { run: deadLetteredRun, canCancel: false }));
    expect(html).toContain("Đã ngừng thử lại: hết lượt");
  });

  it("renders dead letter message for circuit_open", () => {
    const deadLetteredRun: Run = {
      ...baseRun,
      status: "FAILED",
      deadLetteredAt: "2026-11-30T10:05:00.000Z",
      deadLetterReason: "circuit_open",
    };
    const html = renderToStaticMarkup(createElement(RunDetail, { run: deadLetteredRun, canCancel: false }));
    expect(html).toContain("Đã ngừng thử lại: worker lỗi liên tiếp");
  });

  it("renders outcome card with Tải lại for QUEUED and collapsible log", () => {
    const html = renderToStaticMarkup(createElement(RunDetail, { run: baseRun, canCancel: false }));
    expect(html).toContain("Kết quả &amp; việc tiếp theo");
    expect(html).toContain("Đang chờ worker");
    expect(html).toContain("QUEUED");
    expect(html).toContain("Tải lại");
    expect(html).toContain("<details><summary>Log chi tiết</summary>");
    expect(html).not.toContain("<details open");
  });

  it("renders summary and Về task link for SUCCEEDED run", () => {
    const okRun: Run = {
      ...baseRun,
      status: "SUCCEEDED",
      outputSummary: "Đã sửa xong bug login",
    };
    const html = renderToStaticMarkup(createElement(RunDetail, { run: okRun, canCancel: false }));
    expect(html).toContain("Thành công");
    expect(html).toContain("Đã sửa xong bug login");
    expect(html).toContain('href="/projects/test-proj/tasks/1"');
    expect(html).toContain("Về task");
  });

  it("renders readable error explanation, Sửa hợp đồng and Giao lại for FAILED run", () => {
    const failedRun: Run = {
      ...baseRun,
      status: "FAILED",
      errorCode: "no_matching_files",
    };
    const html = renderToStaticMarkup(createElement(RunDetail, { run: failedRun, canCancel: false }));
    expect(html).toContain("Thất bại");
    expect(html).toContain("Kiểm tra mục File được phép sửa trong hợp đồng.");
    expect(html).toContain("no_matching_files");
    expect(html).toContain('href="/projects/test-proj/tasks/1/contract"');
    expect(html).toContain("Sửa hợp đồng");
    expect(html).toContain('href="/projects/test-proj/tasks/1"');
    expect(html).toContain("Giao lại");
  });

  it("renders raw error code when errorCode is unknown", () => {
    const failedRun: Run = {
      ...baseRun,
      status: "FAILED",
      errorCode: "some_future_code",
    };
    const html = renderToStaticMarkup(createElement(RunDetail, { run: failedRun, canCancel: false }));
    expect(html).toContain("some_future_code");
  });

  it("omits patch proposals section when none exist", () => {
    const html = renderToStaticMarkup(createElement(RunDetail, { run: baseRun, canCancel: false, patchProposals: [] }));
    expect(html).not.toContain("Patch agent đề xuất");
  });

  it("renders patch proposals with copy/download actions, apply guide, and redaction warning", () => {
    const proposal: RunPatchProposal = {
      id: "c0000000-0000-4000-a000-000000000001",
      runId: baseRun.id,
      summary: "Đổi cấu hình và thêm log",
      patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+[REDACTED]\n",
      touchedPaths: ["src/a.ts"],
      notes: ["Cần kiểm tra lại env"],
      redacted: true,
      createdAt: "2026-12-18T00:00:00.000Z",
    };
    const html = renderToStaticMarkup(
      createElement(RunDetail, { run: baseRun, canCancel: false, patchProposals: [proposal] }),
    );
    expect(html).toContain("Patch agent đề xuất");
    expect(html).toContain("Patch do AI đề xuất, cần người đọc kỹ trước khi áp dụng.");
    expect(html).toContain("Một số dòng giống secret đã được che; patch có thể không áp dụng nguyên vẹn");
    expect(html).toContain("Đổi cấu hình và thêm log");
    expect(html).toContain("src/a.ts");
    expect(html).toContain("Cần kiểm tra lại env");
    expect(html).toContain("Sao chép patch");
    expect(html).toContain("Tải file .patch");
    expect(html).toContain(`run-${baseRun.id}-1.patch`);
    expect(html).toContain("git apply --check");
    expect(html).toContain("diff-line-add");
    expect(html).toContain("diff-line-del");
  });

  it("renders <script> in patch as literal text (XSS protection)", () => {
    const xssProposal: RunPatchProposal = {
      id: "c0000000-0000-4000-a000-000000000002",
      runId: baseRun.id,
      summary: "XSS test",
      patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n+<script>alert('xss')</script>\n",
      touchedPaths: ["src/a.ts"],
      notes: [],
      redacted: false,
      createdAt: "2026-12-18T00:00:00.000Z",
    };
    const html = renderToStaticMarkup(
      createElement(RunDetail, { run: baseRun, canCancel: false, patchProposals: [xssProposal] }),
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("P2-05B: renders agentConfigVersion as v<N> · <model> or Không có dữ liệu for legacy/unassigned runs", () => {
    const withVersion = renderToStaticMarkup(
      createElement(RunDetail, {
        run: { ...baseRun, agentConfigVersion: { version: 3, model: "claude-opus-5-5" } },
        canCancel: false,
      }),
    );
    expect(withVersion).toContain("Cấu hình agent");
    expect(withVersion).toContain("v3 · claude-opus-5-5");

    const withDefaultModel = renderToStaticMarkup(
      createElement(RunDetail, {
        run: { ...baseRun, agentConfigVersion: { version: 2, model: null } },
        canCancel: false,
      }),
    );
    expect(withDefaultModel).toContain("v2 · (mặc định)");

    const legacyRun = renderToStaticMarkup(
      createElement(RunDetail, {
        run: { ...baseRun, agentConfigVersion: null },
        canCancel: false,
      }),
    );
    expect(legacyRun).toContain("Cấu hình agent");
    expect(legacyRun).toContain("Không có dữ liệu");
  });
});
