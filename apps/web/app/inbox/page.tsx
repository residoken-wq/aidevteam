import type { OwnerInboxResponse, PendingReleaseStatus } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, type Me } from "../../lib/server-api";
import { CopyCommandButton } from "../approvals/copy-command-button";
import { TableWrap } from "../components/ui";

export const dynamic = "force-dynamic";

const RELEASE_STATUS_LABELS: Record<PendingReleaseStatus, string> = {
  waiting_uat: "Chờ duyệt UAT",
  waiting_production: "Chờ duyệt Production",
  approved: "Đã duyệt",
  rejected: "Đã từ chối",
};

export default async function OwnerInboxPage() {
  const [me, data] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<OwnerInboxResponse>("/owner-inbox"),
  ]);

  return (
    <div className="stack">
      <p>
        <Link href="/">← Trang chủ</Link>
      </p>
      <h1>Việc chờ Owner {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>

      {data === null ? (
        <p role="status">Bạn chưa có quyền xem việc chờ Owner trong tổ chức này.</p>
      ) : (
        <>
          <p data-testid="inbox-total-count">
            Tổng số việc chờ: <strong className="tabular-nums">{data.totalCount}</strong>
          </p>

          <section className="section-block" data-testid="inbox-releases-section">
            <h2>Release chờ duyệt ({data.releases.count})</h2>
            {data.releases.items.length === 0 ? (
              <p>Không có việc chờ</p>
            ) : (
              <TableWrap label="Danh sách release chờ duyệt">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Dự án</th>
                      <th scope="col">Phiên bản</th>
                      <th scope="col">SHA</th>
                      <th scope="col">Digest</th>
                      <th scope="col">Trạng thái</th>
                      <th scope="col">Lệnh duyệt</th>
                    </tr>
                  </thead>
                  <tbody data-capture-mask="">
                    {data.releases.items.map((rel) => (
                      <tr key={rel.id} data-testid={`inbox-release-${rel.digest}`}>
                        <td>{rel.projectSlug}</td>
                        <td>
                          v{rel.releaseVersion} ({rel.kind})
                        </td>
                        <td>
                          <code title={rel.targetSha}>{rel.targetSha.slice(0, 7)}</code>
                        </td>
                        <td>
                          <code>{rel.digest}</code>
                        </td>
                        <td>{RELEASE_STATUS_LABELS[rel.status]}</td>
                        <td>
                          {rel.approveLink ? (
                            <div className="cluster">
                              <code>{rel.approveLink.command}</code>
                              <CopyCommandButton command={rel.approveLink.command} />
                              {rel.approveLink.url ? (
                                <a href={rel.approveLink.url} rel="noopener noreferrer" target="_blank">
                                  Duyệt trên GitHub
                                </a>
                              ) : null}
                            </div>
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

          <section className="section-block" data-testid="inbox-prs-section">
            <h2>Pull Request đang mở ({data.pullRequests.count})</h2>
            {data.pullRequests.items.length === 0 ? (
              <p>Không có việc chờ</p>
            ) : (
              <TableWrap label="Danh sách Pull Request đang mở">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Repo</th>
                      <th scope="col">PR</th>
                      <th scope="col">Tiêu đề</th>
                      <th scope="col">Cập nhật</th>
                    </tr>
                  </thead>
                  <tbody data-capture-mask="">
                    {data.pullRequests.items.map((pr) => (
                      <tr key={`${pr.repoId}-${pr.number}`} data-testid={`inbox-pr-${pr.repoId}-${pr.number}`}>
                        <td>{pr.repoFullName}</td>
                        <td>
                          #{pr.number}
                          {pr.url ? (
                            <>
                              {" "}
                              <a href={pr.url} rel="noopener noreferrer" target="_blank">
                                Mở trên GitHub
                              </a>
                            </>
                          ) : null}
                        </td>
                        <td>{pr.title}</td>
                        <td>{pr.updatedAt}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>

          <section className="section-block" data-testid="inbox-contracts-section">
            <h2>Hợp đồng task chờ duyệt ({data.taskContracts.count})</h2>
            {data.taskContracts.items.length === 0 ? (
              <p>Không có việc chờ</p>
            ) : (
              <TableWrap label="Danh sách hợp đồng task chờ duyệt">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Dự án</th>
                      <th scope="col">Task</th>
                      <th scope="col">Tiêu đề</th>
                      <th scope="col">Trạng thái</th>
                      <th scope="col">Cập nhật</th>
                    </tr>
                  </thead>
                  <tbody data-capture-mask="">
                    {data.taskContracts.items.map((t) => (
                      <tr key={t.id} data-testid={`inbox-contract-${t.id}`}>
                        <td>{t.projectName}</td>
                        <td>
                          <Link href={`/projects/${encodeURIComponent(t.projectSlug)}/tasks/${t.number}/contract`}>
                            #{t.number}
                          </Link>
                        </td>
                        <td>{t.title}</td>
                        <td>{t.status}</td>
                        <td>{t.updatedAt}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>

          <section className="section-block" data-testid="inbox-escalations-section">
            <h2>Escalation fix-loop đang mở ({data.escalations.count})</h2>
            {data.escalations.items.length === 0 ? (
              <p>Không có việc chờ</p>
            ) : (
              <TableWrap label="Danh sách escalation fix-loop đang mở">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Dự án</th>
                      <th scope="col">Task</th>
                      <th scope="col">PR</th>
                      <th scope="col">Lý do</th>
                      <th scope="col">Thời điểm</th>
                    </tr>
                  </thead>
                  <tbody data-capture-mask="">
                    {data.escalations.items.map((esc) => (
                      <tr key={esc.id} data-testid={`inbox-escalation-${esc.id}`}>
                        <td>{esc.projectName}</td>
                        <td>
                          <Link href={`/projects/${encodeURIComponent(esc.projectSlug)}/tasks/${esc.taskNumber}`}>
                            #{esc.taskNumber} — {esc.taskTitle}
                          </Link>
                        </td>
                        <td>
                          {esc.repoFullName} #{esc.prNumber}
                          {esc.prUrl ? (
                            <>
                              {" "}
                              <a href={esc.prUrl} rel="noopener noreferrer" target="_blank">
                                Mở trên GitHub
                              </a>
                            </>
                          ) : null}
                        </td>
                        <td>{esc.reason}</td>
                        <td>{esc.escalatedAt}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>
        </>
      )}
    </div>
  );
}
