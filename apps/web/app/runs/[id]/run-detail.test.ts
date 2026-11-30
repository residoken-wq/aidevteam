import type { Run } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
});
