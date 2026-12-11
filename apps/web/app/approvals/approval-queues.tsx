import type { ApprovalQueuesResponse, ReleaseTrainState } from "@aidevteam/contracts";
import { TableWrap } from "../components/ui";
import { MobileCardList } from "../components/responsive-list";
import { ApprovalCountdown } from "./approval-countdown";

const TRAIN_STATE_LABELS: Record<ReleaseTrainState, string> = {
  open: "Đang mở",
  manifest_attached: "Đã gắn manifest",
  cancelled: "Đã huỷ",
};

const WINDOW_REASON_LABELS: Record<string, string> = {
  approval_expired: "Hết hạn",
  ttl_not_configured: "Chưa cấu hình TTL",
  policy_invalid: "Policy không hợp lệ",
  policy_version_mismatch: "Sai phiên bản policy",
  approver_not_in_policy: "Người duyệt không nằm trong policy",
  rejected_after_approval: "Đã bị từ chối sau khi duyệt",
  target_sha_changed: "Target SHA không khớp",
  manifest_changed: "Digest manifest không khớp",
  pipeline_run_changed: "Pipeline run không khớp",
  no_approval: "Chưa có biên nhận duyệt",
  manifest_invalid: "Manifest không hợp lệ",
};

export function safeGithubHttpsUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string" || !url.startsWith("https://github.com/")) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") return null;
    if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;
    return url;
  } catch {
    return null;
  }
}

export function ApprovalQueuesSections({
  queues,
  nowMs,
}: {
  queues: ApprovalQueuesResponse;
  nowMs: number;
}) {
  return (
    <>
      <section className="section-top section-block" data-testid="release-trains-section">
        <h2>Release train</h2>
        {queues.train_window.available ? (
          <p>
            Cửa sổ hôm nay ({queues.train_window.train_date}):{" "}
            {queues.train_window.windows && queues.train_window.windows.length > 0
              ? queues.train_window.windows
                  .map(
                    (w) =>
                      `${w.execution_time_local} (${w.is_before_cutoff ? "Trước giờ cắt sổ" : "Đã qua giờ cắt sổ"})`,
                  )
                  .join(" · ")
              : `cắt sổ ${queues.train_window.execution_time_local}`}{" "}
            ({queues.train_window.timezone}) ·{" "}
            {queues.train_window.is_before_cutoff ? "Trước giờ cắt sổ" : "Đã qua giờ cắt sổ"}
          </p>
        ) : (
          <p role="status">
            Cửa sổ release train chưa khả dụng ({queues.train_window.reason ?? "unavailable"}).
          </p>
        )}

        {queues.trains.length === 0 ? (
          <p>Chưa có train nào trong 14 ngày</p>
        ) : (
          <>
            <TableWrap label="Danh sách release train" desktopOnly>
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Ngày train</th>
                    <th>Khung giờ</th>
                    <th>Trạng thái</th>
                    <th>Manifest digest</th>
                    <th>PR manifest</th>
                  </tr>
                </thead>
                <tbody>
                  {queues.trains.map((train) => {
                    const prUrl = safeGithubHttpsUrl(train.manifest_pr_url);
                    return (
                      <tr key={`${train.project_slug}-${train.train_date}-${train.train_window}`}>
                        <td>{train.project_slug}</td>
                        <td>{train.train_date}</td>
                        <td>{train.train_window}</td>
                        <td>
                          {TRAIN_STATE_LABELS[train.state]} ({train.state})
                        </td>
                        <td>
                          {train.manifest_digest ? <code>{train.manifest_digest}</code> : "—"}
                        </td>
                        <td>
                          {prUrl ? (
                            <a href={prUrl} rel="noopener noreferrer" target="_blank">
                              Xem PR trên GitHub
                            </a>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
            <MobileCardList
              ariaLabel="Danh sách release train"
              testId="release-trains-mobile-list"
              items={queues.trains.map((train) => {
                const prUrl = safeGithubHttpsUrl(train.manifest_pr_url);
                return {
                  key: `${train.project_slug}-${train.train_date}-${train.train_window}`,
                  title: `${train.project_slug} (${train.train_date})`,
                  badge: (
                    <span className={train.state === "cancelled" ? "badge badge-neutral" : "badge badge-info"}>
                      {TRAIN_STATE_LABELS[train.state]}
                    </span>
                  ),
                  fields: [
                    { label: "Khung giờ", value: train.train_window },
                    { label: "Trạng thái", value: train.state },
                  ],
                  details: [
                    { label: "Manifest digest", value: train.manifest_digest ? <code>{train.manifest_digest}</code> : "—" },
                  ],
                  actions: prUrl ? (
                    <a href={prUrl} rel="noopener noreferrer" target="_blank" className="btn btn-secondary btn-sm">
                      Xem PR trên GitHub
                    </a>
                  ) : undefined,
                };
              })}
            />
          </>
        )}
      </section>

      <section className="section-block" data-testid="open-hotfixes-section">
        <h2>Hotfix đang mở</h2>
        {queues.hotfixes.length === 0 ? (
          <p>Không có hotfix nào đang mở</p>
        ) : (
          <>
            <TableWrap label="Danh sách hotfix đang mở" desktopOnly>
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Incident</th>
                    <th>Mức độ</th>
                    <th>Trạng thái</th>
                    <th>Manifest digest</th>
                    <th>Thời điểm mở</th>
                    <th>Sự kiện mới nhất</th>
                    <th>Giải trình</th>
                    <th>Bằng chứng</th>
                  </tr>
                </thead>
                <tbody>
                  {queues.hotfixes.map((hf) => {
                    const prUrl = safeGithubHttpsUrl(hf.manifest_pr_url);
                    return (
                      <tr key={`${hf.project_slug}-${hf.incident_id}`}>
                        <td>{hf.project_slug}</td>
                        <td>
                          <code>{hf.incident_id}</code>
                        </td>
                        <td>{hf.severity}</td>
                        <td>{hf.state}</td>
                        <td>
                          {hf.manifest_digest ? (
                            <>
                              <code>{hf.manifest_digest}</code>
                              {prUrl ? (
                                <>
                                  {" "}
                                  <a href={prUrl} rel="noopener noreferrer" target="_blank">
                                    PR
                                  </a>
                                </>
                              ) : null}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>{hf.opened_at}</td>
                        <td>
                          {hf.latest_event
                            ? `${hf.latest_event.to_state} (${hf.latest_event.recorded_at})`
                            : "—"}
                        </td>
                        <td>{hf.has_justification ? "Có" : "Không"}</td>
                        <td>{hf.has_evidence ? "Có" : "Không"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
            <MobileCardList
              ariaLabel="Danh sách hotfix đang mở"
              testId="open-hotfixes-mobile-list"
              items={queues.hotfixes.map((hf) => {
                const prUrl = safeGithubHttpsUrl(hf.manifest_pr_url);
                return {
                  key: `${hf.project_slug}-${hf.incident_id}`,
                  title: (
                    <>
                      <code>{hf.incident_id}</code> · {hf.project_slug}
                    </>
                  ),
                  badge: <span className="badge badge-danger">{hf.severity}</span>,
                  fields: [
                    { label: "Trạng thái", value: hf.state },
                    { label: "Giải trình", value: hf.has_justification ? "Có" : "Không" },
                    { label: "Bằng chứng", value: hf.has_evidence ? "Có" : "Không" },
                  ],
                  details: [
                    { label: "Manifest digest", value: hf.manifest_digest ? <code>{hf.manifest_digest}</code> : "—" },
                    { label: "Thời điểm mở", value: hf.opened_at },
                    {
                      label: "Sự kiện mới nhất",
                      value: hf.latest_event ? `${hf.latest_event.to_state} (${hf.latest_event.recorded_at})` : "—",
                    },
                  ],
                  actions: prUrl ? (
                    <a href={prUrl} rel="noopener noreferrer" target="_blank" className="btn btn-secondary btn-sm">
                      Xem PR
                    </a>
                  ) : undefined,
                };
              })}
            />
          </>
        )}
      </section>

      <section className="section-block" data-testid="approval-windows-section">
        <h2>Hạn hiệu lực approval</h2>
        <p role="status">
          <strong>Chỉ để xem. Deploy vẫn phải qua gate lúc deploy.</strong>
        </p>
        {queues.approval_windows.length === 0 ? (
          <p>Chưa có biên nhận approval nào trong cửa sổ theo dõi</p>
        ) : (
          <>
            <TableWrap label="Danh sách hạn hiệu lực approval" desktopOnly>
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Release</th>
                    <th>Môi trường</th>
                    <th>Digest</th>
                    <th>Trạng thái hiệu lực</th>
                    <th>Đếm ngược / Hạn</th>
                    <th>Lý do</th>
                  </tr>
                </thead>
                <tbody>
                  {queues.approval_windows.map((win) => {
                    const isExpired = win.reasons.includes("approval_expired");
                    return (
                      <tr key={`${win.manifest_id}-${win.environment}`}>
                        <td>{win.project_slug}</td>
                        <td>
                          v{win.release_version} ({win.kind})
                        </td>
                        <td>{win.environment}</td>
                        <td>
                          <code>{win.digest}</code>
                        </td>
                        <td>
                          {win.eligible
                            ? "Hợp lệ"
                            : isExpired
                              ? "Hết hạn"
                              : "Không hợp lệ"}
                        </td>
                        <td>
                          {win.eligible && win.expires_at ? (
                            <ApprovalCountdown expiresAt={win.expires_at} initialNowMs={nowMs} />
                          ) : isExpired ? (
                            <strong>Hết hạn</strong>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          {win.reasons.length === 0
                            ? "—"
                            : win.reasons.map((r) => WINDOW_REASON_LABELS[r] ?? r).join(", ")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
            <MobileCardList
              ariaLabel="Danh sách hạn hiệu lực approval"
              testId="approval-windows-mobile-list"
              items={queues.approval_windows.map((win) => {
                const isExpired = win.reasons.includes("approval_expired");
                return {
                  key: `${win.manifest_id}-${win.environment}`,
                  title: `${win.project_slug} · v${win.release_version}`,
                  badge: (
                    <span className={win.eligible ? "badge badge-success" : isExpired ? "badge badge-danger" : "badge badge-warning"}>
                      {win.eligible ? "Hợp lệ" : isExpired ? "Hết hạn" : "Không hợp lệ"}
                    </span>
                  ),
                  fields: [
                    { label: "Môi trường", value: win.environment },
                    { label: "Loại", value: win.kind },
                    {
                      label: "Đếm ngược / Hạn",
                      value:
                        win.eligible && win.expires_at ? (
                          <ApprovalCountdown expiresAt={win.expires_at} initialNowMs={nowMs} />
                        ) : isExpired ? (
                          <strong>Hết hạn</strong>
                        ) : (
                          "—"
                        ),
                    },
                  ],
                  details: [
                    { label: "Digest", value: <code>{win.digest}</code> },
                    {
                      label: "Lý do",
                      value:
                        win.reasons.length === 0
                          ? "—"
                          : win.reasons.map((r) => WINDOW_REASON_LABELS[r] ?? r).join(", "),
                    },
                  ],
                };
              })}
            />
          </>
        )}
      </section>
    </>
  );
}
