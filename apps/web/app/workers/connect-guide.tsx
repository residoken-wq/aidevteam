"use client";

import type { Worker } from "@aidevteam/contracts";
import { useEffect, useState } from "react";
import { CopyBlock } from "../../lib/copy-block";

export const RUNNER_ISOLATION_DOC_URL =
  "https://github.com/residoken-wq/aidevteam/blob/main/docs/operations/RUNNER_ISOLATION.md";

export const REMOTE_WORKER_INSTALL_CMD = [
  "sudo deploy/runner/install-remote-worker.sh --image ghcr.io/<owner>/aidevteam-api@sha256:<digest> --dry-run",
  "sudo deploy/runner/install-remote-worker.sh --image ghcr.io/<owner>/aidevteam-api@sha256:<digest>",
].join("\n");

export const REMOTE_WORKER_START_CMD = [
  "sudo systemctl enable --now aidevteam-remote-worker",
  "journalctl -u aidevteam-remote-worker",
].join("\n");

export function buildRemoteWorkerEnvConfig(workerSlug: string, origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  return [
    `CONTROL_CENTER_URL=${cleanOrigin}/api`,
    "WORKER_API_TOKEN_FILE=/etc/aidevteam-runner/worker-token",
    `WORKER_LABEL=${workerSlug}`,
    "WORKER_CONCURRENCY=1",
    "RUNNER_TIMEOUT_MS=900000",
    "CODING_RUNNER_REPO_ROOT=/srv/aidevteam-runner/repos",
    "CODING_RUNNER_WORKTREE_ROOT=/srv/aidevteam-runner/worktrees",
    "WORKER_REMOTE_PUBLISH_ENABLED=false",
    "CODING_TEST_SANDBOX_ENABLED=false",
    "CODING_TEST_IMAGE=<ghcr.io/owner/aidevteam-runner@sha256:...>",
    "CODING_TEST_NETWORK=none",
    "CODING_TEST_TIMEOUT_MS=600000",
    "CODING_TEST_MEMORY=2g",
    "CODING_TEST_CPUS=2",
    "CODING_TEST_PIDS_LIMIT=256",
    "CODING_TEST_USERNS_UID_BASE=",
  ].join("\n");
}

export interface ConnectGuideProps {
  workerSlug: string;
  workerType: Worker["type"];
  origin?: string;
}

export function ConnectGuide({ workerSlug, workerType, origin }: ConnectGuideProps) {
  const [clientOrigin, setClientOrigin] = useState<string>(origin ?? "https://<control-center-origin>");

  useEffect(() => {
    if (!origin && typeof window !== "undefined" && window.location?.origin) {
      setClientOrigin(window.location.origin);
    }
  }, [origin]);

  if (workerType === "mock") {
    return (
      <details data-testid={`connect-guide-${workerSlug}`}>
        <summary>Hướng dẫn kết nối</summary>
        <p className="muted">Worker mock chạy giả, không cần cấu hình.</p>
      </details>
    );
  }

  const effectiveOrigin = origin ?? clientOrigin;
  const envConfig = buildRemoteWorkerEnvConfig(workerSlug, effectiveOrigin);

  return (
    <details data-testid={`connect-guide-${workerSlug}`}>
      <summary>Hướng dẫn kết nối</summary>
      <div className="stack card-subtle">
        <div className="stack-sm">
          <strong>Bước 1: Tạo cấu hình /etc/aidevteam-runner/remote-worker.env trên VPS runner</strong>
          <p className="muted">
            Token lưu riêng tại <code>/etc/aidevteam-runner/worker-token</code> (<code>&lt;token&gt;</code> — token do
            người vận hành tạo trên máy, không dán vào đây).
          </p>
          <CopyBlock
            content={envConfig}
            label="remote-worker.env"
            testId={`copy-env-${workerSlug}`}
          />
        </div>

        <div className="stack-sm">
          <strong>Bước 2: Cài đặt và khởi động service trên VPS runner</strong>
          <CopyBlock
            content={REMOTE_WORKER_INSTALL_CMD}
            label="Lệnh cài đặt (install-remote-worker.sh)"
            testId={`copy-install-${workerSlug}`}
          />
          <CopyBlock
            content={REMOTE_WORKER_START_CMD}
            label="Lệnh khởi động (systemd)"
            testId={`copy-start-${workerSlug}`}
          />
        </div>

        <div className="stack-sm">
          <strong>Bước 3: Kiểm tra kết nối</strong>
          <p className="muted">
            Kiểm tra: badge chuyển sang Online trong ~1 phút. Xem chi tiết tại{" "}
            <a href={RUNNER_ISOLATION_DOC_URL} target="_blank" rel="noopener noreferrer">
              docs/operations/RUNNER_ISOLATION.md
            </a>
            .
          </p>
        </div>
      </div>
    </details>
  );
}
