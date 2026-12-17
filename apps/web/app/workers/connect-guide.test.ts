import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildRemoteWorkerEnvConfig,
  ConnectGuide,
  REMOTE_WORKER_INSTALL_CMD,
  REMOTE_WORKER_START_CMD,
  RUNNER_ISOLATION_DOC_URL,
} from "./connect-guide";

describe("ConnectGuide (UXR-5)", () => {
  it("renders short message for mock workers", () => {
    const html = renderToStaticMarkup(
      createElement(ConnectGuide, {
        workerSlug: "mock-1",
        workerType: "mock",
      }),
    );

    expect(html).toContain("Hướng dẫn kết nối");
    expect(html).toContain("Worker mock chạy giả, không cần cấu hình");
    expect(html).not.toContain("CONTROL_CENTER_URL=");
  });

  it("renders 3-step remote_coding guide with exact env keys, commands, and doc link", () => {
    const html = renderToStaticMarkup(
      createElement(ConnectGuide, {
        workerSlug: "runner-alpha",
        workerType: "remote_coding",
        origin: "https://cc.example.invalid",
      }),
    );

    expect(html).toContain("Hướng dẫn kết nối");
    expect(html).toContain("CONTROL_CENTER_URL=https://cc.example.invalid/api");
    expect(html).toContain("WORKER_LABEL=runner-alpha");
    expect(html).toContain("WORKER_API_TOKEN_FILE=/etc/aidevteam-runner/worker-token");
    expect(html).toContain("token do người vận hành tạo trên máy, không dán vào đây");
    expect(html).toContain("install-remote-worker.sh");
    expect(html).toContain("systemctl enable --now aidevteam-remote-worker");
    expect(html).toContain("Kiểm tra: badge chuyển sang Online trong ~1 phút");
    expect(html).toContain(RUNNER_ISOLATION_DOC_URL);
  });

  it("builds remote-worker.env with all keys from remote-worker.env.example", () => {
    const cfg = buildRemoteWorkerEnvConfig("runner-1", "https://cc.example.invalid/");
    const expectedKeys = [
      "CONTROL_CENTER_URL=https://cc.example.invalid/api",
      "WORKER_API_TOKEN_FILE=/etc/aidevteam-runner/worker-token",
      "WORKER_LABEL=runner-1",
      "WORKER_CONCURRENCY=1",
      "RUNNER_TIMEOUT_MS=900000",
      "CODING_RUNNER_REPO_ROOT=/srv/aidevteam-runner/repos",
      "CODING_RUNNER_WORKTREE_ROOT=/srv/aidevteam-runner/worktrees",
      "WORKER_REMOTE_PUBLISH_ENABLED=false",
      "CODING_TEST_SANDBOX_ENABLED=false",
      "CODING_TEST_IMAGE=",
      "CODING_TEST_NETWORK=none",
      "CODING_TEST_TIMEOUT_MS=600000",
      "CODING_TEST_MEMORY=2g",
      "CODING_TEST_CPUS=2",
      "CODING_TEST_PIDS_LIMIT=256",
      "CODING_TEST_USERNS_UID_BASE=",
    ];
    for (const entry of expectedKeys) {
      expect(cfg).toContain(entry);
    }
    expect(REMOTE_WORKER_INSTALL_CMD).toContain("sudo deploy/runner/install-remote-worker.sh");
    expect(REMOTE_WORKER_START_CMD).toContain("journalctl -u aidevteam-remote-worker");
  });
});
