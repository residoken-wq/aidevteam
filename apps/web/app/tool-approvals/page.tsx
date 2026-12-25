import type { RunToolApprovalsResponse } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, type Me } from "../../lib/server-api";
import { ToolApprovalInbox } from "./tool-approval-inbox";

export const dynamic = "force-dynamic";

/** SDK-2a (ADR-013 §2.5): inbox of pending tool calls of sdk_agent runs, for maintainers of the active org. */
export default async function ToolApprovalsPage() {
  const [me, data] = await Promise.all([apiGet<Me>("/auth/me"), apiGet<RunToolApprovalsResponse>("/tool-approvals")]);

  return (
    <div className="stack">
      <p>
        <Link href="/runs">← Lượt chạy</Link>
      </p>
      <h1>Duyệt tool agent {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>
      <p className="muted">
        Agent SDK hỏi ý kiến trước khi chạy lệnh có rủi ro. Quyết định là của người duyệt; quá 30 phút không quyết định thì lệnh bị coi
        như từ chối.
      </p>
      {data === null ? (
        <p role="status">Bạn chưa có quyền duyệt tool agent trong tổ chức này.</p>
      ) : (
        <ToolApprovalInbox items={data.items} timezone={me?.activeOrg?.timezone} />
      )}
    </div>
  );
}
