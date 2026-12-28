import type { ProviderAccount, ProviderUsageMode } from "@aidevteam/contracts";
import Link from "next/link";
import { resolveOrgTimezone } from "../../lib/datetime";
import { GuidedEmptyState } from "../../lib/empty-state";
import { homeCrumb } from "../../lib/nav";
import { apiGet, can, type Me } from "../../lib/server-api";
import { PageWithCreate } from "../components/collapsible-create";
import { TableWrap } from "../components/ui";
import {
  ChangeLicenseForm,
  CreateProviderAccountForm,
  ProviderAccountRowActions,
  ProviderSecretActions,
  ProviderUsageModeActions,
} from "./forms";

export const dynamic = "force-dynamic";

const LICENSE_LABELS: Record<string, string> = {
  approved: "Đã duyệt",
  unverified: "Chưa xác minh",
  prohibited: "Cấm",
};

const USAGE_MODE_LABELS: Record<ProviderUsageMode, string> = {
  api: "API (nền tảng gọi bằng key)",
  assisted: "Hỗ trợ (người dùng tự chạy, không cần key)",
};

const SECRET_KEY_PROVIDERS: ReadonlySet<string> = new Set(["anthropic", "google"]);

function supportsApiKey(a: Pick<ProviderAccount, "provider" | "usageMode">): boolean {
  return a.usageMode === "api" && SECRET_KEY_PROVIDERS.has(a.provider);
}

function formatSecretDate(iso: string, timezone?: string | null): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("vi-VN", { timeZone: resolveOrgTimezone(timezone) });
}

function renderSecretStatus(a: ProviderAccount, timezone?: string | null) {
  if (!supportsApiKey(a)) {
    return (
      <span data-testid="secret-ref-status" className="badge">
        Không cần
      </span>
    );
  }
  if (a.secretRefStatus === "configured") {
    const dateLabel = formatSecretDate(a.updatedAt, timezone);
    const label = a.keyHint
      ? `Đã cấu hình · …${a.keyHint} · ${dateLabel}`
      : `Đã cấu hình · ${dateLabel}`;
    return (
      <span data-testid="secret-ref-status" className="badge badge-success">
        {label}
      </span>
    );
  }
  return (
    <span data-testid="secret-ref-status" className="badge badge-warning">
      Chưa có
    </span>
  );
}

export default async function ProviderAccountsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: ProviderAccount[] }>(
    `/provider-accounts?archived=${showArchived ? "true" : "false"}`,
  );
  const canWrite = can(me, "provider_account:write");
  const canLicense = can(me, "provider_account:license");
  const canChangeUsageMode = can(me, "provider_account:usage_mode");
  const canSecretWrite = can(me, "provider_secret:write");
  const showActionsColumn = canWrite || canSecretWrite;
  const orgTimezone = me?.activeOrg?.timezone;

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Tài khoản provider" }]}
      title={`Tài khoản provider${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý tài khoản provider, trạng thái cấu hình secret và trạng thái giấy phép."
      createForm={
        data !== null && canWrite ? (
          <div id="create-provider-account-form">
            <CreateProviderAccountForm canChangeUsageMode={canChangeUsageMode} />
          </div>
        ) : undefined
      }
      actions={
        showArchived ? (
          <Link href="/provider-accounts" className="btn btn-secondary btn-sm">
            Ẩn mục đã lưu trữ
          </Link>
        ) : (
          <Link href="/provider-accounts?archived=true" className="btn btn-secondary btn-sm">
            Hiện cả mục đã lưu trữ
          </Link>
        )
      }
    >
      <p className="muted">
        Tài khoản provider là tài khoản dịch vụ AI (Claude, Gemini, …) mà agent dùng. Với tài khoản Anthropic hoặc
        Google ở chế độ API, <code>org_admin</code> tự đặt, thay hoặc xoá API key trực tiếp trên giao diện này
        (yêu cầu xác thực lại bằng passkey); hệ thống mã hoá key và không bao giờ hiển thị lại. Nếu chưa có passkey,
        hãy thiết lập tại mục <Link href="/profile#account-security-heading">Bảo mật tài khoản</Link> trong Hồ sơ.
      </p>
      <p className="field-hint">
        <strong>Chế độ dùng:</strong> tài khoản Anthropic mới mặc định ở chế độ API; các provider khác (gồm Google)
        mặc định ở chế độ Hỗ trợ.{" "}
        {canChangeUsageMode
          ? "Với tài khoản Anthropic hoặc Google, org_admin có thể đổi chế độ trực tiếp trên danh sách (yêu cầu xác thực lại bằng passkey)."
          : "Đổi chế độ: liên hệ org_admin hoặc Platform Operator."}
      </p>
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem tài khoản provider trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <GuidedEmptyState
              testId="empty-provider-accounts"
              title="Chưa có tài khoản provider nào."
              description="Thêm tài khoản provider ở biểu mẫu phía trên để gắn cho agent; với tài khoản Anthropic, org_admin tự đặt API key trực tiếp trên UI (cần passkey)."
              readonlyDescription="Chưa có tài khoản provider nào trong tổ chức này."
              actionHref="#create-provider-account-form"
              actionLabel="Thêm tài khoản provider"
              canAction={canWrite}
            />
          ) : (
            <>
              <p className="field-hint">
                <strong>Giấy phép:</strong> <code>Đã duyệt</code> mới gắn được vào agent và đặt API key;{" "}
                <code>Chưa xác minh</code> hoặc <code>Cấm</code> thì agent không dùng được. Việc duyệt là quyết định
                của người có thẩm quyền (thứ tự: tạo tài khoản provider → duyệt giấy phép → đặt key / gắn vào agent).
              </p>
              <TableWrap label="Danh sách tài khoản provider" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Provider</th>
                      <th>Chế độ</th>
                      <th className="col-secondary">Cấu hình secret</th>
                      <th title="Đã duyệt mới gắn được vào agent; Chưa xác minh hoặc Cấm thì agent không dùng được. Việc duyệt là quyết định của người có thẩm quyền.">
                        Giấy phép
                      </th>
                      <th>Trạng thái</th>
                      {showActionsColumn ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((a) => (
                      <tr key={a.slug} data-testid={`pa-${a.slug}`}>
                        <td data-label="Mã">{a.slug}</td>
                        <td data-label="Tên">{a.name}</td>
                        <td data-label="Provider">{a.provider}</td>
                        <td data-label="Chế độ">
                          <div className="cluster-sm">
                            <span data-testid="usage-mode">
                              {USAGE_MODE_LABELS[a.usageMode] ?? a.usageMode}
                            </span>
                            {canChangeUsageMode && !a.archivedAt && SECRET_KEY_PROVIDERS.has(a.provider) ? (
                              <ProviderUsageModeActions slug={a.slug} currentMode={a.usageMode} />
                            ) : null}
                          </div>
                        </td>
                        <td data-label="Cấu hình secret" className="col-secondary">
                          <div className="stack-xs" data-capture-mask="">
                            {renderSecretStatus(a, orgTimezone)}
                          </div>
                        </td>
                        <td data-label="Giấy phép">
                          <div className="cluster-sm">
                            <span data-testid="license-status">
                              {LICENSE_LABELS[a.licenseStatus] ?? a.licenseStatus}
                            </span>
                            {canLicense && !a.archivedAt ? (
                              <ChangeLicenseForm slug={a.slug} currentStatus={a.licenseStatus} />
                            ) : null}
                          </div>
                        </td>
                        <td data-label="Trạng thái">{a.archivedAt ? "Đã lưu trữ" : "Đang dùng"}</td>
                        {showActionsColumn ? (
                          <td data-label="Thao tác">
                            {a.archivedAt ? null : (
                              <div className="stack-xs">
                                {canWrite ? (
                                  <ProviderAccountRowActions
                                    slug={a.slug}
                                    name={a.name}
                                    description={a.description}
                                  />
                                ) : null}
                                {canSecretWrite && supportsApiKey(a) ? (
                                  <ProviderSecretActions
                                    slug={a.slug}
                                    provider={a.provider}
                                    secretRefStatus={a.secretRefStatus}
                                  />
                                ) : null}
                              </div>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
