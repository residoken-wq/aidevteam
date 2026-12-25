import type { RunToolApproval } from "@aidevteam/contracts";
import Link from "next/link";
import { formatDateTime } from "../../lib/datetime";
import { minutesLeft } from "../../lib/run-agent";
import { TableWrap } from "../components/ui";

/** SDK-2a: list of pending approvals; deciding happens on the run page, next to the agent timeline. */
export function ToolApprovalInbox({ items, timezone }: { items: readonly RunToolApproval[]; timezone?: string | null }) {
  if (items.length === 0) {
    return (
      <p data-testid="tool-approvals-empty" role="status">
        Không có lệnh tool nào chờ duyệt.
      </p>
    );
  }
  return (
    <TableWrap label="Lệnh tool chờ duyệt">
      <table data-testid="tool-approvals-table">
        <thead>
          <tr>
            <th scope="col">Dự án</th>
            <th scope="col">Task</th>
            <th scope="col">Tool</th>
            <th scope="col">Mô tả</th>
            <th scope="col">Gửi lúc</th>
            <th scope="col">Còn lại</th>
            <th scope="col">Lượt chạy</th>
          </tr>
        </thead>
        <tbody data-capture-mask="">
          {items.map((a) => (
            <tr key={a.id} data-testid="tool-approval-row">
              <td>{a.projectSlug}</td>
              <td>#{a.taskNumber}</td>
              <td>
                <code>{a.tool}</code>
              </td>
              <td className="pre-wrap text-sm">{a.inputSummary.length > 200 ? `${a.inputSummary.slice(0, 200)}…` : a.inputSummary}</td>
              <td>{formatDateTime(a.requestedAt, timezone)}</td>
              <td className="tabular-nums">{minutesLeft(a.expiresAt)} phút</td>
              <td>
                <Link href={`/runs/${encodeURIComponent(a.runId)}`}>Mở để duyệt</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}
