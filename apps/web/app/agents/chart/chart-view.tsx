"use client";

import type { Agent } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type DragEvent, type FormEvent } from "react";
import { sendJson } from "../../../lib/api-errors";
import { buildOrgTree, canDrop, type OrgTreeNode } from "../../../lib/org-tree";

interface OrgChartProps {
  agents: Agent[];
  canWrite: boolean;
}

export function OrgChart({ agents, canWrite }: OrgChartProps) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const tree = buildOrgTree(agents);

  async function moveAgent(dragSlug: string, targetSlug: string | null) {
    if (!canDrop(tree, dragSlug, targetSlug)) {
      setError("Không thể chọn cấp trên này: sẽ tạo vòng lặp trong sơ đồ tổ chức.");
      return;
    }
    setSaving(true);
    setError(null);
    const r = await sendJson("PATCH", `/api/agents/${encodeURIComponent(dragSlug)}`, {
      reportsToSlug: targetSlug,
    });
    setSaving(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  function onDropRoot(e: DragEvent<HTMLElement>) {
    e.preventDefault();
    const dragSlug = e.dataTransfer.getData("text/plain");
    if (dragSlug) void moveAgent(dragSlug, null);
  }

  function onDropNode(e: DragEvent<HTMLElement>, targetSlug: string) {
    e.preventDefault();
    e.stopPropagation();
    const dragSlug = e.dataTransfer.getData("text/plain");
    if (dragSlug && dragSlug !== targetSlug) {
      void moveAgent(dragSlug, targetSlug);
    }
  }

  return (
    <div className="stack">
      {error ? (
        <p id={errorId} role="alert" className="alert-error">
          {error}
        </p>
      ) : null}

      {canWrite ? (
        <div
          role="region"
          aria-label="Không có quản lý (gốc)"
          data-testid="drop-root"
          onDragOver={canWrite && !saving ? (e) => e.preventDefault() : undefined}
          onDrop={canWrite && !saving ? onDropRoot : undefined}
          className="org-drop-root"
        >
          <strong>Không có quản lý (gốc)</strong>
          <p className="mt-1">Kéo agent vào đây để đặt làm agent gốc (không có cấp trên).</p>
        </div>
      ) : null}

      <div data-testid="org-tree">
        {tree.length === 0 ? (
          <p>Chưa có agent nào.</p>
        ) : (
          <ul className="list-plain stack-sm">
            {tree.map((node) => (
              <li key={node.slug}>
                <TreeNodeItem
                  node={node}
                  tree={tree}
                  agents={agents}
                  canWrite={canWrite}
                  saving={saving}
                  errorId={error ? errorId : undefined}
                  onDropNode={onDropNode}
                  moveAgent={moveAgent}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function TreeNodeItem({
  node,
  tree,
  agents,
  canWrite,
  saving,
  errorId,
  onDropNode,
  moveAgent,
}: {
  node: OrgTreeNode;
  tree: OrgTreeNode[];
  agents: Agent[];
  canWrite: boolean;
  saving: boolean;
  errorId?: string;
  onDropNode: (e: DragEvent<HTMLElement>, targetSlug: string) => void;
  moveAgent: (dragSlug: string, targetSlug: string | null) => Promise<void>;
}) {
  const nodeClass = [
    "org-node",
    !node.enabled ? "org-node-disabled" : "",
    canWrite ? "org-node-draggable" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      data-testid={`agent-node-${node.slug}`}
      draggable={canWrite && !saving ? true : undefined}
      onDragStart={
        canWrite && !saving
          ? (e) => {
              e.dataTransfer.setData("text/plain", node.slug);
            }
          : undefined
      }
      onDragOver={canWrite && !saving ? (e) => e.preventDefault() : undefined}
      onDrop={canWrite && !saving ? (e) => onDropNode(e, node.slug) : undefined}
      className={nodeClass}
    >
      <div>
        <strong>{node.name}</strong> <code>({node.slug})</code>
      </div>
      <div>
        <small className="muted">
          Chức danh: {node.title ?? "—"} · Trạng thái: {node.enabled ? "Đang bật" : "Đã tắt"}
          {node.cycle ? " · (Vòng lặp)" : ""}
        </small>
      </div>

      {canWrite ? (
        <div className="mt-2">
          <KeyboardControl node={node} tree={tree} agents={agents} saving={saving} errorId={errorId} onMove={moveAgent} />
        </div>
      ) : null}

      {node.children.length > 0 ? (
        <ul className="org-children stack-sm">
          {node.children.map((child) => (
            <li key={child.slug}>
              <TreeNodeItem
                node={child}
                tree={tree}
                agents={agents}
                canWrite={canWrite}
                saving={saving}
                errorId={errorId}
                onDropNode={onDropNode}
                moveAgent={moveAgent}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function KeyboardControl({
  node,
  tree,
  agents,
  saving,
  errorId,
  onMove,
}: {
  node: OrgTreeNode;
  tree: OrgTreeNode[];
  agents: Agent[];
  saving: boolean;
  errorId?: string;
  onMove: (dragSlug: string, targetSlug: string | null) => Promise<void>;
}) {
  const validManagers = agents.filter(
    (a) => a.slug !== node.slug && canDrop(tree, node.slug, a.slug),
  );

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const target = String(d.get("reportsToSlug") ?? "");
    void onMove(node.slug, target ? target : null);
  }

  const hasValidCurrent = node.reportsToSlug && validManagers.some((m) => m.slug === node.reportsToSlug);

  return (
    <form onSubmit={onSubmit} aria-label={`Đổi cấp trên ${node.slug}`} className="form-inline-compact">
      <label className="cluster-sm">
        Báo cáo cho:{" "}
        <select
          name="reportsToSlug"
          aria-label="Báo cáo cho"
          defaultValue={hasValidCurrent ? node.reportsToSlug! : ""}
          disabled={saving}
          aria-describedby={errorId}
        >
          <option value="">(gốc - không có quản lý)</option>
          {validManagers.map((m) => (
            <option key={m.slug} value={m.slug}>
              {m.name} ({m.slug})
            </option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={saving} className="btn-secondary">
        Lưu
      </button>
    </form>
  );
}
