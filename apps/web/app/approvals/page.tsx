import type {
  Approval,
  ApprovalQueuesResponse,
  PendingReleaseStatus,
  PendingReleasesResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { ApprovalQueuesSections } from "./approval-queues";
import { CopyCommandButton } from "./copy-command-button";

export const dynamic = "force-dynamic";

const STATUS_LABELS: Record<PendingReleaseStatus, string> = {
  waiting_uat: "Chờ duyệt UAT",
  waiting_production: "Chờ duyệt Production",
  approved: "Đã duyệt",
  rejected: "Đã từ chối",
};

export default async function ApprovalsPage() {
  const [me, data, pending, queues] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<{ items: Approval[] }>("/approvals"),
    apiGet<PendingReleasesResponse>("/approvals/pending-releases"),
    apiGet<ApprovalQueuesResponse>("/approvals/queues"),
  ]);
  const nowMs = Date.now();

  return (
    <div>
      <p style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
        <Link href="/">← Trang chủ</Link>
        <Link href="/releases/calendar">Lịch release &amp; approval →</Link>
        {can(me, "audit:read") ? (
          <Link href="/audit">Trình duyệt audit &amp; xuất biên nhận →</Link>
        ) : null}
      </p>
      <h1>Duyệt release {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>

      <p role="status">
        <strong>Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR.</strong>
      </p>

      {data === null || pending === null || queues === null ? (
        <p role="status">Bạn chưa có quyền xem duyệt release trong tổ chức này.</p>
      ) : (
        <>
          <section style={{ marginBottom: "2rem" }} data-testid="pending-releases-section">
            <h2>Release chờ duyệt</h2>
            {pending.items.length === 0 ? (
              <p>Chưa có release manifest</p>
            ) : (
              <div style={{ display: "grid", gap: "1rem" }}>
                {pending.items.map((rel) => (
                  <article
                    key={rel.id}
                    data-testid={`release-card-${rel.digest}`}
                    style={{
                      border: "1px solid #d0d7de",
                      borderRadius: "6px",
                      padding: "1rem",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "0.5rem" }}>
                      <strong>
                        {rel.projectSlug} · v{rel.releaseVersion} ({rel.kind})
                      </strong>
                      <span data-testid={`release-status-${rel.digest}`}>
                        {STATUS_LABELS[rel.status]} ({rel.status})
                      </span>
                    </div>

                    <p style={{ margin: "0.5rem 0" }}>
                      SHA: <code title={rel.targetSha}>{rel.targetSha.slice(0, 7)}</code> · Digest:{" "}
                      <code>{rel.digest}</code> · Tạo lúc: {rel.createdAt}
                    </p>

                    {rel.invalid ? (
                      <p role="status">
                        <strong>Manifest không hợp lệ (lỗi đọc canonical_json).</strong>
                      </p>
                    ) : (
                      <div>
                        <p style={{ margin: "0.25rem 0" }}>
                          <strong>Images:</strong>{" "}
                          {rel.images.length === 0
                            ? "—"
                            : rel.images.map((img) => `${img.name}: ${img.ref}`).join("; ")}
                        </p>
                        <p style={{ margin: "0.25rem 0" }}>
                          <strong>CI runs:</strong>{" "}
                          {rel.pipelineRuns.length === 0
                            ? "—"
                            : rel.pipelineRuns.map((run, idx) => (
                                <span key={`${run.workflow}-${run.runId}`}>
                                  {idx > 0 ? ", " : ""}
                                  {run.url ? (
                                    <a href={run.url} rel="noopener noreferrer" target="_blank">
                                      {run.workflow} #{run.runId}
                                    </a>
                                  ) : (
                                    `${run.workflow} #${run.runId}`
                                  )}
                                </span>
                              ))}
                        </p>
                        <p style={{ margin: "0.25rem 0" }}>
                          <strong>Migrations:</strong>{" "}
                          {rel.migrations.length === 0 ? "Không có" : rel.migrations.join(", ")}
                        </p>
                        <p style={{ margin: "0.25rem 0" }}>
                          <strong>PR trong lô:</strong>{" "}
                          {rel.pullRequests.length === 0
                            ? "Không có"
                            : rel.pullRequests.map((n) => `#${n}`).join(", ")}
                        </p>
                        <p style={{ margin: "0.25rem 0" }}>
                          <strong>Rollback:</strong> {rel.rollbackPlan ?? "—"}
                        </p>
                      </div>
                    )}

                    <div style={{ margin: "0.5rem 0" }}>
                      <strong>Biên nhận:</strong>{" "}
                      {rel.approvals.length === 0 ? (
                        <span>Chưa có biên nhận</span>
                      ) : (
                        <ul>
                          {rel.approvals.map((a) => (
                            <li key={a.id}>
                              {a.environment}: {a.decision} · GitHub ID {a.approverGithubUserId} · {a.decidedAt}
                              {a.sourceCommentUrl ? (
                                <>
                                  {" · "}
                                  <a href={a.sourceCommentUrl} rel="noopener noreferrer" target="_blank">
                                    Comment trên PR
                                  </a>
                                </>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {rel.approveLink ? (
                      <div style={{ marginTop: "0.75rem", display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
                        <span>Lệnh duyệt:</span>
                        <code>{rel.approveLink.command}</code>
                        <CopyCommandButton command={rel.approveLink.command} />
                        {rel.approveLink.url ? (
                          <a href={rel.approveLink.url} rel="noopener noreferrer" target="_blank">
                            Duyệt trên GitHub
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </section>

          <section data-testid="approval-receipts-section">
            <h2>Lịch sử biên nhận duyệt</h2>
            {data.items.length === 0 ? (
              <p>Chưa có bản ghi duyệt</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Môi trường</th>
                    <th>Quyết định</th>
                    <th>Commit (target_sha)</th>
                    <th>Digest</th>
                    <th>Pipeline run</th>
                    <th>Người duyệt (GitHub ID số)</th>
                    <th>Thời điểm quyết định</th>
                    <th>Thời điểm ghi</th>
                    <th>Nguồn</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={item.id} data-testid={`approval-${item.id}`}>
                      <td>{item.environment}</td>
                      <td>{item.decision}</td>
                      <td>
                        <code>{item.targetSha}</code>
                      </td>
                      <td>
                        <code>{item.releaseManifestDigest}</code>
                      </td>
                      <td>{item.pipelineRunId}</td>
                      <td>{item.approverGithubUserId}</td>
                      <td>{item.decidedAt}</td>
                      <td>{item.recordedAt}</td>
                      <td>
                        {item.sourceCommentUrl ? (
                          <a href={item.sourceCommentUrl} rel="noopener noreferrer" target="_blank">
                            Comment trên PR
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <ApprovalQueuesSections queues={queues} nowMs={nowMs} />
        </>
      )}
    </div>
  );
}
