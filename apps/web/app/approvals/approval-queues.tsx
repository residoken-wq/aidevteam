import type {
  ApprovalQueuesResponse,
  ProjectTrainOverrideState,
  ReleaseTrainState,
} from "@aidevteam/contracts";
import { TableWrap } from "../components/ui";
import { ApprovalCountdown } from "./approval-countdown";

const TRAIN_STATE_LABELS: Record<ReleaseTrainState, string> = {
  open: "Đang mở",
  manifest_attached: "Đã gắn manifest",
  cancelled: "Đã huỷ",
};

const OVERRIDE_STATE_LABELS: Record<ProjectTrainOverrideState, string> = {
  active: "đang áp dụng",
  expired: "hết hạn – đang chặn",
  frozen: "tạm khoá",
};

const WINDOW_REASON_LABELS: Record<string, string> = {
  approval_expired: "Hết hạn",
  ttl_not_configured: "Chưa cấu hình TTL",
  policy_invalid: "Policy không hợp lệ",
  policy_version_mismatch: "Sai phiên bản policy",
  approver_not_in_allowlist: "Người duyệt không còn trong allowlist",
  approver_not_in_policy: "Người duyệt không nằm trong policy",
  receipt_already_deployed: "Biên nhận đã dùng cho một lần deploy",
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
          // Policy schedule (09:00 / 17:00) and train_window.timezone belong to policies/approval-policy.yaml,
          // not the org's display timezone (MO-09B exception).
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

        {queues.project_train_overrides.length > 0 ? (
          <div className="stack-sm" data-testid="project-train-overrides-section">
            <h3>Giới hạn release train theo project</h3>
            <TableWrap label="Giới hạn release train theo project" responsive>
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Số lô/ngày</th>
                    <th>Khung giờ</th>
                    <th>Hết hạn</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {queues.project_train_overrides.map((ovr) => (
                    <tr key={ovr.project_slug}>
                      <td data-label="Project">{ovr.project_slug}</td>
                      <td data-label="Số lô/ngày">{ovr.max_batches_per_project_per_day}</td>
                      <td data-label="Khung giờ">
                        {ovr.windows.length > 0 ? ovr.windows.join(", ") : "—"}
                      </td>
                      <td data-label="Hết hạn">{ovr.expires_on}</td>
                      <td data-label="Trạng thái">{OVERRIDE_STATE_LABELS[ovr.state]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        ) : null}

        {queues.trains.length === 0 ? (
          <p>Chưa có train nào trong 14 ngày</p>
        ) : (
          <TableWrap label="Danh sách release train" responsive>
            <table>
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Ngày train</th>
                  <th>Khung giờ</th>
                  <th>Trạng thái</th>
                  <th className="col-secondary">Manifest digest</th>
                  <th>PR manifest</th>
                </tr>
              </thead>
              <tbody>
                {queues.trains.map((train) => {
                  const prUrl = safeGithubHttpsUrl(train.manifest_pr_url);
                  return (
                    <tr key={`${train.project_slug}-${train.train_date}-${train.train_window}`}>
                      <td data-label="Project">{train.project_slug}</td>
                      <td data-label="Ngày train">{train.train_date}</td>
                      <td data-label="Khung giờ">{train.train_window}</td>
                      <td data-label="Trạng thái">
                        {TRAIN_STATE_LABELS[train.state]} ({train.state})
                      </td>
                      <td data-label="Manifest digest" className="col-secondary">
                        {train.manifest_digest ? <code data-capture-mask="">{train.manifest_digest}</code> : "—"}
                      </td>
                      <td data-label="PR manifest">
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
        )}
      </section>

      <section className="section-block" data-testid="open-hotfixes-section">
        <h2>Hotfix đang mở</h2>
        {queues.hotfixes.length === 0 ? (
          <p>Không có hotfix nào đang mở</p>
        ) : (
          <TableWrap label="Danh sách hotfix đang mở" responsive>
            <table>
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Incident</th>
                  <th>Mức độ</th>
                  <th>Trạng thái</th>
                  <th className="col-secondary">Manifest digest</th>
                  <th className="col-secondary">Thời điểm mở</th>
                  <th className="col-secondary">Sự kiện mới nhất</th>
                  <th>Giải trình</th>
                  <th>Bằng chứng</th>
                </tr>
              </thead>
              <tbody>
                {queues.hotfixes.map((hf) => {
                  const prUrl = safeGithubHttpsUrl(hf.manifest_pr_url);
                  return (
                    <tr key={`${hf.project_slug}-${hf.incident_id}`}>
                      <td data-label="Project">{hf.project_slug}</td>
                      <td data-label="Incident">
                        <code>{hf.incident_id}</code>
                      </td>
                      <td data-label="Mức độ">{hf.severity}</td>
                      <td data-label="Trạng thái">{hf.state}</td>
                      <td data-label="Manifest digest" className="col-secondary">
                        {hf.manifest_digest ? (
                          <>
                            <code data-capture-mask="">{hf.manifest_digest}</code>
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
                      <td data-label="Thời điểm mở" className="col-secondary">{hf.opened_at}</td>
                      <td data-label="Sự kiện mới nhất" className="col-secondary">
                        {hf.latest_event
                          ? `${hf.latest_event.to_state} (${hf.latest_event.recorded_at})`
                          : "—"}
                      </td>
                      <td data-label="Giải trình">{hf.has_justification ? "Có" : "Không"}</td>
                      <td data-label="Bằng chứng">{hf.has_evidence ? "Có" : "Không"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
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
          <TableWrap label="Danh sách hạn hiệu lực approval" responsive>
            <table>
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Release</th>
                  <th>Môi trường</th>
                  <th className="col-secondary">Digest</th>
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
                      <td data-label="Project">{win.project_slug}</td>
                      <td data-label="Release">
                        v{win.release_version} ({win.kind})
                      </td>
                      <td data-label="Môi trường">{win.environment}</td>
                      <td data-label="Digest" className="col-secondary">
                        <code data-capture-mask="">{win.digest}</code>
                      </td>
                      <td data-label="Trạng thái hiệu lực">
                        {win.eligible
                          ? "Hợp lệ"
                          : isExpired
                            ? "Hết hạn"
                            : "Không hợp lệ"}
                      </td>
                      <td data-label="Đếm ngược / Hạn">
                        {win.eligible && win.expires_at ? (
                          <ApprovalCountdown expiresAt={win.expires_at} initialNowMs={nowMs} />
                        ) : isExpired ? (
                          <strong>Hết hạn</strong>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label="Lý do">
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
        )}
      </section>
    </>
  );
}
