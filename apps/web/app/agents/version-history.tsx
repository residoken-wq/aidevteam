"use client";

import type { AgentConfigVersion } from "@aidevteam/contracts";
import { useEffect, useState } from "react";
import { formatDateTime } from "../../lib/datetime";
import { TableWrap } from "../components/ui";

export function describeVersionChanges(
  current: AgentConfigVersion,
  previous: AgentConfigVersion | undefined,
): string {
  if (!previous) {
    if (current.version === 1) {
      const providerLabel = current.providerAccountName ?? current.providerAccountSlug ?? "—";
      const capsLabel = current.capabilities.length > 0 ? current.capabilities.join(", ") : "—";
      const parts = [
        `Tên: ${current.name}`,
        `Chức danh: ${current.title ?? "—"}`,
        `Model: ${current.model ?? "(mặc định)"}`,
        `Tài khoản provider: ${providerLabel}`,
        `Số việc tối đa: ${current.maxActiveTasks}`,
        `Năng lực: ${capsLabel}`,
      ];
      if (current.description) {
        parts.push(`Mô tả: ${current.description}`);
      }
      return `Khởi tạo (${parts.join("; ")})`;
    }
    return "Không có bản trước trong trang này";
  }

  const changes: string[] = [];
  if (current.name !== previous.name) {
    changes.push(`Tên: ${previous.name} → ${current.name}`);
  }
  if (current.title !== previous.title) {
    changes.push(`Chức danh: ${previous.title ?? "—"} → ${current.title ?? "—"}`);
  }
  if (current.model !== previous.model) {
    changes.push(`Model: ${previous.model ?? "(mặc định)"} → ${current.model ?? "(mặc định)"}`);
  }
  if (
    current.providerAccountSlug !== previous.providerAccountSlug ||
    current.providerAccountName !== previous.providerAccountName
  ) {
    const prevProvider = previous.providerAccountName ?? previous.providerAccountSlug ?? "—";
    const nextProvider = current.providerAccountName ?? current.providerAccountSlug ?? "—";
    changes.push(`Tài khoản provider: ${prevProvider} → ${nextProvider}`);
  }
  const prevCaps = previous.capabilities.join(", ");
  const nextCaps = current.capabilities.join(", ");
  if (prevCaps !== nextCaps) {
    changes.push(`Năng lực: ${prevCaps || "—"} → ${nextCaps || "—"}`);
  }
  if (current.maxActiveTasks !== previous.maxActiveTasks) {
    changes.push(`Số việc tối đa: ${previous.maxActiveTasks} → ${current.maxActiveTasks}`);
  }
  if (current.description !== previous.description) {
    changes.push(`Mô tả: ${previous.description ?? "—"} → ${current.description ?? "—"}`);
  }

  return changes.length > 0 ? changes.join("; ") : "Không có thay đổi";
}

export function AgentVersionHistory({
  agents,
  initialSlug,
  initialVersions,
  timezone,
}: {
  agents: Array<{ slug: string; name: string }>;
  initialSlug?: string | null;
  initialVersions?: AgentConfigVersion[];
  timezone?: string | null;
}) {
  const defaultSlug = initialSlug ?? agents[0]?.slug ?? "";
  const [selectedSlug, setSelectedSlug] = useState(defaultSlug);
  const [versions, setVersions] = useState<AgentConfigVersion[]>(initialVersions ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedSlug(initialSlug ?? agents[0]?.slug ?? "");
    setVersions(initialVersions ?? []);
    setError(null);
  }, [initialSlug, initialVersions, agents]);

  async function loadVersions(slug: string) {
    setSelectedSlug(slug);
    if (!slug) {
      setVersions([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(slug)}/versions?limit=50`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setError(`Không tải được lịch sử cấu hình (HTTP ${res.status}).`);
        setVersions([]);
        return;
      }
      const data = (await res.json()) as { items?: AgentConfigVersion[] };
      setVersions(data.items ?? []);
    } catch {
      setError("Không tải được lịch sử cấu hình.");
    } finally {
      setLoading(false);
    }
  }

  if (agents.length === 0) return null;

  return (
    <section
      aria-label="Lịch sử cấu hình"
      className="card stack-sm section-top"
      data-testid="agent-version-history"
    >
      <div className="cluster-between">
        <h2>Lịch sử cấu hình</h2>
        <div className="cluster-sm">
          <label className="field">
            Agent{" "}
            <select
              aria-label="Chọn agent xem lịch sử cấu hình"
              value={selectedSlug}
              onChange={(e) => void loadVersions(e.target.value)}
              data-testid="agent-history-select"
            >
              {agents.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.name} ({a.slug})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void loadVersions(selectedSlug)}
            disabled={loading || !selectedSlug}
          >
            {loading ? "Đang tải..." : "Tải lại lịch sử"}
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="alert-error">
          {error}
        </p>
      ) : null}

      {versions.length === 0 ? (
        <p className="muted" data-testid="agent-history-empty">
          {loading ? "Đang tải lịch sử cấu hình..." : "Chưa có lịch sử cấu hình."}
        </p>
      ) : (
        <TableWrap label="Lịch sử cấu hình agent" responsive>
          <table>
            <thead>
              <tr>
                <th>Phiên bản</th>
                <th>Thời điểm</th>
                <th>Thay đổi so với bản trước</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((item, idx) => (
                <tr key={item.id} data-testid={`agent-version-v${item.version}`}>
                  <td data-label="Phiên bản" className="tabular-nums">
                    v{item.version}
                  </td>
                  <td data-label="Thời điểm" className="tabular-nums">
                    {formatDateTime(item.createdAt, timezone)}
                  </td>
                  <td data-label="Thay đổi so với bản trước">
                    {describeVersionChanges(item, versions[idx + 1])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}
