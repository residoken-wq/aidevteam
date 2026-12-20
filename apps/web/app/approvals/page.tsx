import type {
  Approval,
  ApprovalQueuesResponse,
  PendingReleaseStatus,
  PendingReleasesResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { EmptyState, PageHeader, TableWrap } from "../components/ui";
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
    <div className="stack">
      <PageHeader
        title={`Duyệt release${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
        subtitle="Theo dõi các release manifest chờ duyệt và hàng đợi phê duyệt."
        actions={
          <>
            <Link href="/releases/calendar" className="btn btn-secondary btn-sm">
              Lịch release &amp; approval →
            </Link>
            {can(me, "audit:read") ? (
              <Link href="/audit" className="btn btn-secondary btn-sm">
                Trình duyệt audit &amp; xuất biên nhận →
              </Link>
            ) : null}
          </>
        }
      />

      <p role="status" className="banner-info">
        <strong>Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR.</strong>
      </p>

      {data === null || pending === null || queues === null ? (
        <p role="status">Bạn chưa có quyền xem duyệt release trong tổ chức này.</p>
      ) : (
        <>
          <section className="section-block" data-testid="pending-releases-section">
            <h2>Release chờ duyệt</h2>
            {pending.items.length === 0 ? (
              <EmptyState title="Chưa có release manifest" />
            ) : (
              <div className="stack">
                {pending.items.map((rel) => (
                  <article
                    key={rel.id}
                    data-testid={`release-card-${rel.digest}`}
                    className="card stack-sm"
                  >
                    <div className="cluster-between">
                      <strong>
                        {rel.projectSlug} · v{rel.releaseVersion} ({rel.kind})
                      </strong>
                      <span data-testid={`release-status-${rel.digest}`} className="badge badge-neutral">
                        {STATUS_LABELS[rel.status]} ({rel.status})
                      </span>
                    </div>

                    <p>
                      SHA: <code title={rel.targetSha}>{rel.targetSha.slice(0, 7)}</code> · Digest:{" "}
                      <code data-capture-mask="">{rel.digest}</code> · Tạo lúc: {rel.createdAt}
                    </p>

                    {rel.invalid ? (
                      <p role="status" className="banner-danger">
                        <strong>Manifest không hợp lệ (lỗi đọc canonical_json).</strong>
                      </p>
                    ) : (
                      <div className="stack-sm">
                        <p>
                          <strong>Images:</strong>{" "}
                          {rel.images.length === 0
                            ? "—"
                            : rel.images.map((img) => `${img.name}: ${img.ref}`).join("; ")}
                        </p>
                        <p>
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
                        <p>
                          <strong>Migrations:</strong>{" "}
                          {rel.migrations.length === 0 ? "Không có" : rel.migrations.join(", ")}
                        </p>
                        <p>
                          <strong>PR trong lô:</strong>{" "}
                          {rel.pullRequests.length === 0
                            ? "Không có"
                            : rel.pullRequests.map((n) => `#${n}`).join(", ")}
                        </p>
                        <p>
                          <strong>Rollback:</strong> {rel.rollbackPlan ?? "—"}
                        </p>
                      </div>
                    )}

                    <div>
                      <strong>Biên nhận:</strong>{" "}
                      {rel.approvals.length === 0 ? (
                        <span>Chưa có biên nhận</span>
                      ) : (
                        <ul>
                          {rel.approvals.map((a) => (
                            <li key={a.id}>
                              {a.environment}: {a.decision} · GitHub ID <span data-capture-mask="">{a.approverGithubUserId}</span> · {a.decidedAt}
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
                      <div className="cluster mt-2">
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
              <TableWrap label="Lịch sử biên nhận duyệt">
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
                          <code data-capture-mask="">{item.releaseManifestDigest}</code>
                        </td>
                        <td>{item.pipelineRunId}</td>
                        <td data-capture-mask="">{item.approverGithubUserId}</td>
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
              </TableWrap>
            )}
          </section>

          <ApprovalQueuesSections queues={queues} nowMs={nowMs} />
        </>
      )}
    </div>
  );
}
