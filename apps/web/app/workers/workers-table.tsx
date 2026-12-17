import type { AgentMonitorResponse, LiveStatus, Worker } from "@aidevteam/contracts";
import {
  buildWorkerLiveStatusMap,
  getWorkerStatusBadge,
  resolveWorkerLiveStatus,
} from "../../lib/worker-status";
import { TableWrap } from "../components/ui";
import { ConnectGuide } from "./connect-guide";
import { WorkerRowActions } from "./forms";

export interface WorkersTableProps {
  workers: readonly Worker[];
  tableLabel: string;
  projectColumnHeader: string;
  projectFallback: string;
  monitor: AgentMonitorResponse | null;
  canWrite: boolean;
  responsive?: boolean;
}

/**
 * Shared workers table used by both `/workers` and `/projects/[slug]/workers`.
 */
export function WorkersTable({
  workers,
  tableLabel,
  projectColumnHeader,
  projectFallback,
  monitor,
  canWrite,
  responsive = true,
}: WorkersTableProps) {
  const showLiveStatus = monitor !== null;
  const liveStatusBySlug = showLiveStatus ? buildWorkerLiveStatusMap(monitor) : null;

  return (
    <TableWrap label={tableLabel} responsive={responsive}>
      <table>
        <thead>
          <tr>
            <th>Mã</th>
            <th>Tên</th>
            <th>Loại</th>
            <th className="col-secondary">Thư mục làm việc</th>
            <th>{projectColumnHeader}</th>
            <th>Trạng thái</th>
            {showLiveStatus ? <th>Kết nối</th> : null}
            <th>Hướng dẫn</th>
            {canWrite ? <th>Thao tác</th> : null}
          </tr>
        </thead>
        <tbody>
          {workers.map((w) => {
            const liveStatus: LiveStatus | null = liveStatusBySlug
              ? resolveWorkerLiveStatus(w, liveStatusBySlug)
              : null;
            const liveBadge = liveStatus ? getWorkerStatusBadge(liveStatus) : null;

            return (
              <tr key={w.slug} data-testid={`worker-${w.slug}`}>
                <td data-label="Mã">{w.slug}</td>
                <td data-label="Tên">{w.name}</td>
                <td data-label="Loại">{w.type}</td>
                <td data-label="Thư mục làm việc" className="col-secondary">
                  <code>{w.workspacePath}</code>
                </td>
                <td data-label={projectColumnHeader}>{w.projectSlug ?? projectFallback}</td>
                <td data-label="Trạng thái">
                  {w.archivedAt ? "Đã lưu trữ" : w.enabled ? "Đang bật" : "Đã tắt"}
                </td>
                {showLiveStatus && liveBadge && liveStatus ? (
                  <td data-label="Kết nối">
                    <span data-status={liveStatus} className={liveBadge.badgeClass}>
                      {liveBadge.label}
                    </span>
                  </td>
                ) : null}
                <td data-label="Hướng dẫn">
                  <ConnectGuide workerSlug={w.slug} workerType={w.type} />
                </td>
                {canWrite ? (
                  <td data-label="Thao tác">
                    {w.archivedAt ? null : (
                      <WorkerRowActions slug={w.slug} name={w.name} enabled={w.enabled} />
                    )}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableWrap>
  );
}
