"use client";

import type { ProjectGithubConnectionStatus } from "@aidevteam/contracts";
import { formatDateTime, formatTimezoneLabel } from "../../../../lib/datetime";
import { IconCheckSquare, IconX } from "../../../components/icons";

export interface FormattedVietnamTime {
  relative: string;
  absolute: string;
}

/**
 * Formats an ISO timestamp into Vietnamese relative text ("5 phút trước")
 * paired with an absolute timestamp in the active org's timezone for `title`.
 */
export function formatVietnamRelativeTime(
  iso: string | null,
  now: Date = new Date(),
  timezone?: string | null,
): FormattedVietnamTime | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const absolute = `${formatDateTime(iso, timezone)} (${formatTimezoneLabel(timezone, date)})`;
  const diffSec = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));

  let relative: string;
  if (diffSec < 60) {
    relative = "vừa xong";
  } else if (diffSec < 3600) {
    relative = `${Math.floor(diffSec / 60)} phút trước`;
  } else if (diffSec < 86400) {
    relative = `${Math.floor(diffSec / 3600)} giờ trước`;
  } else {
    relative = `${Math.floor(diffSec / 86400)} ngày trước`;
  }

  return { relative, absolute };
}

function StatusIcon({ ok }: { ok: boolean }) {
  return ok ? (
    <IconCheckSquare size={16} aria-hidden="true" />
  ) : (
    <IconX size={16} aria-hidden="true" />
  );
}

export function GithubConnectionStatusCard({
  status,
  now,
  timezone,
}: {
  status: ProjectGithubConnectionStatus | null;
  now?: Date;
  timezone?: string | null;
}) {
  if (!status) {
    return null;
  }

  const webhookTime = formatVietnamRelativeTime(status.lastWebhookAt, now, timezone);
  const syncTime = formatVietnamRelativeTime(status.lastRepoSyncAt, now, timezone);
  const needsInitialSync = status.lastRepoSyncAt === null && status.linkableRepoCount === 0;

  return (
    <section
      className="card stack-sm"
      data-testid="github-connection-status-card"
      aria-label="Tình trạng kết nối GitHub"
    >
      <div className="cluster-between">
        <h3>Tình trạng kết nối GitHub</h3>
        <span className="muted tabular-nums">
          {status.linkableRepoCount} repo khả dụng · {status.linkedRepoCount} đã gắn
        </span>
      </div>

      <ul className="stack-sm">
        <li className="cluster-sm" data-testid="github-status-app">
          <span className={status.appConfigured ? "badge badge-success" : "badge badge-danger"}>
            <StatusIcon ok={status.appConfigured} />{" "}
            {status.appConfigured ? "GitHub App: Đã cấu hình" : "GitHub App: Chưa cấu hình"}
          </span>
          {!status.appConfigured ? (
            <span className="muted">
              GitHub App chưa được cấu hình trên server. Liên hệ người vận hành.
            </span>
          ) : null}
        </li>

        <li className="cluster-sm" data-testid="github-status-webhook">
          <span className={status.webhookEnabled ? "badge badge-success" : "badge badge-warning"}>
            <StatusIcon ok={status.webhookEnabled} />{" "}
            {status.webhookEnabled ? "Webhook: Đang bật" : "Webhook: Đang tắt"}
          </span>
          {webhookTime ? (
            <span className="muted">
              Sự kiện gần nhất:{" "}
              <time dateTime={status.lastWebhookAt ?? undefined} title={webhookTime.absolute}>
                {webhookTime.relative}
              </time>
            </span>
          ) : (
            <span className="muted">Chưa nhận sự kiện webhook nào.</span>
          )}
          {!status.webhookEnabled ? (
            <span className="muted">
              Webhook đang tắt: repo mới được cấp quyền sẽ không tự hiện. Bấm Đồng bộ từ GitHub sau khi cấp quyền.
            </span>
          ) : null}
        </li>

        <li className="cluster-sm" data-testid="github-status-sync">
          <span className={status.syncEnabled ? "badge badge-success" : "badge badge-neutral"}>
            <StatusIcon ok={status.syncEnabled} />{" "}
            {status.syncEnabled ? "Đồng bộ nền: Đang bật" : "Đồng bộ nền: Đang tắt"}
          </span>
          {syncTime ? (
            <span className="muted">
              Đồng bộ thủ công gần nhất:{" "}
              <time dateTime={status.lastRepoSyncAt ?? undefined} title={syncTime.absolute}>
                {syncTime.relative}
              </time>
            </span>
          ) : (
            <span className="muted">Chưa đồng bộ lần nào.</span>
          )}
          {needsInitialSync ? (
            <span className="muted">
              Gợi ý: Bấm Đồng bộ từ GitHub để tải danh sách repository đã cấp quyền.
            </span>
          ) : null}
        </li>
      </ul>
    </section>
  );
}
