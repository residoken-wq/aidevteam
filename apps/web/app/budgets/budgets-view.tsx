import type {
  AccountBudgetItem,
  BudgetAlertLevel,
  OrgBudgetItem,
  OrgBudgetsResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { formatDateTime } from "../../lib/datetime";
import type { BreadcrumbItem } from "../components/ui";
import { EmptyState, PageHeader, TableWrap } from "../components/ui";
import { formatMicroUsdToUsd } from "../usage/usage-view";

const LICENSE_LABELS: Record<string, string> = {
  approved: "Đã duyệt",
  unverified: "Chưa xác minh",
  prohibited: "Cấm",
};

const SOURCE_LABELS: Record<OrgBudgetItem["source"], string> = {
  org_budget: "Cấu hình tổ chức",
  default_fallback: "Mặc định hệ thống",
  usage_only: "Chưa đặt hạn mức",
};

function progressClass(level: BudgetAlertLevel): string {
  switch (level) {
    case "exceeded":
      return "budget-progress budget-progress-danger";
    case "warning":
      return "budget-progress budget-progress-warning";
    default:
      return "budget-progress budget-progress-ok";
  }
}

function alertBadge(level: BudgetAlertLevel, testId?: string) {
  switch (level) {
    case "exceeded":
      return (
        <span className="badge badge-danger" data-testid={testId}>
          Vượt hạn mức (≥ 100%)
        </span>
      );
    case "warning":
      return (
        <span className="badge badge-warning" data-testid={testId}>
          Cảnh báo (≥ 80%)
        </span>
      );
    case "ok":
      return (
        <span className="badge badge-success" data-testid={testId}>
          Bình thường
        </span>
      );
    case "unconfigured":
      return (
        <span className="badge badge-neutral" data-testid={testId}>
          Chưa đặt hạn mức
        </span>
      );
  }
}

function BudgetProgressCell({
  limitUsdMicros,
  percentUsed,
  alertLevel,
  label,
  alertTestId,
}: {
  limitUsdMicros: string | null;
  percentUsed: number | null;
  alertLevel: BudgetAlertLevel;
  label: string;
  alertTestId: string;
}) {
  if (limitUsdMicros === null || percentUsed === null) {
    return (
      <div className="stack-xs">
        {alertBadge("unconfigured", alertTestId)}
      </div>
    );
  }

  const clamped = Math.min(100, Math.max(0, percentUsed));
  return (
    <div className="stack-xs">
      <div className="budget-progress-row">
        <progress
          className={progressClass(alertLevel)}
          value={clamped}
          max={100}
          aria-label={`${label}: ${percentUsed.toFixed(2)}%`}
        />
        <span className="tabular-nums font-semibold">{percentUsed.toFixed(2)}%</span>
      </div>
      {alertBadge(alertLevel, alertTestId)}
    </div>
  );
}

export interface BudgetsViewProps {
  data: OrgBudgetsResponse | null;
  orgSlug: string | null;
  timezone: string;
  breadcrumbs?: BreadcrumbItem[];
}

export function BudgetsView({
  data,
  orgSlug,
  timezone,
  breadcrumbs = [{ label: "Ngân sách" }],
}: BudgetsViewProps) {
  const hasExceeded =
    data !== null &&
    (data.orgBudgets.some((b) => b.alertLevel === "exceeded") ||
      data.accountBudgets.some((a) => a.alertLevel === "exceeded"));
  const hasWarning =
    data !== null &&
    !hasExceeded &&
    (data.orgBudgets.some((b) => b.alertLevel === "warning") ||
      data.accountBudgets.some((a) => a.alertLevel === "warning"));

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={breadcrumbs}
        title={`Ngân sách tháng${orgSlug ? ` — ${orgSlug}` : ""}`}
        subtitle="Hạn mức, chi phí ước tính đã dùng và số tiền đang giữ chỗ trong tháng (chỉ đọc)."
        actions={
          <Link href="/usage" className="btn btn-secondary btn-sm">
            Phân tích usage
          </Link>
        }
      />

      <div role="status" data-testid="budgets-readonly-banner" className="banner-info">
        Chế độ <strong>chỉ đọc</strong>. Hạn mức ngân sách chỉ được đặt hoặc thay đổi bởi quản trị viên
        qua CLI (<code>budget org set</code>) có ghi nhật ký kiểm toán.
      </div>

      {data === null ? (
        <p role="status" data-testid="budgets-forbidden">
          Bạn chưa có quyền xem ngân sách trong tổ chức này (cần quyền{" "}
          <code>provider_account:read</code>).
        </p>
      ) : (
        <>
          {hasExceeded ? (
            <div role="alert" data-testid="budgets-alert-exceeded" className="banner-danger">
              Cảnh báo: Có hạng mục đã chạm hoặc vượt <strong>100%</strong> hạn mức ngân sách tháng.
            </div>
          ) : hasWarning ? (
            <div role="alert" data-testid="budgets-alert-warning" className="banner-warning">
              Cảnh báo: Có hạng mục đã sử dụng từ <strong>80%</strong> hạn mức ngân sách tháng trở lên.
            </div>
          ) : null}

          <p className="muted" data-testid="budgets-period-meta">
            Kỳ ngân sách: <strong>Tháng {data.month}</strong> ({timezone}) · Cập nhật lúc{" "}
            <strong data-testid="budgets-generated-at">{formatDateTime(data.generatedAt, timezone)}</strong>
          </p>

          <section data-testid="org-budgets-section" className="stack-sm">
            <h2>Ngân sách theo tổ chức</h2>
            {data.orgBudgets.length === 0 ? (
              <EmptyState
                testId="empty-org-budgets"
                title="Chưa cấu hình hạn mức theo tổ chức"
                description="Quản trị viên hệ thống có thể đặt hạn mức qua lệnh CLI budget org set."
              />
            ) : (
              <TableWrap label="Ngân sách theo tổ chức" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Nhà cung cấp</th>
                      <th>Nguồn hạn mức</th>
                      <th>Hạn mức tháng</th>
                      <th>Đã dùng</th>
                      <th>Đã giữ chỗ</th>
                      <th>Tổng cam kết</th>
                      <th>Còn lại</th>
                      <th>Tiến độ &amp; cảnh báo</th>
                      <th>Cập nhật</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.orgBudgets.map((b) => (
                      <tr key={b.provider} data-testid={`org-budget-${b.provider}`}>
                        <td data-label="Nhà cung cấp">
                          <code>{b.provider}</code>
                        </td>
                        <td data-label="Nguồn hạn mức">{SOURCE_LABELS[b.source]}</td>
                        <td data-label="Hạn mức tháng" className="tabular-nums">
                          {b.limitUsdMicros !== null ? formatMicroUsdToUsd(b.limitUsdMicros) : "Chưa đặt"}
                        </td>
                        <td data-label="Đã dùng" className="tabular-nums">
                          {formatMicroUsdToUsd(b.usedUsdMicros)}
                        </td>
                        <td data-label="Đã giữ chỗ" className="tabular-nums">
                          {formatMicroUsdToUsd(b.reservedUsdMicros)}
                        </td>
                        <td data-label="Tổng cam kết" className="tabular-nums">
                          {formatMicroUsdToUsd(b.totalUsdMicros)}
                        </td>
                        <td data-label="Còn lại" className="tabular-nums">
                          {b.remainingUsdMicros !== null ? formatMicroUsdToUsd(b.remainingUsdMicros) : "—"}
                        </td>
                        <td data-label="Tiến độ & cảnh báo">
                          <BudgetProgressCell
                            limitUsdMicros={b.limitUsdMicros}
                            percentUsed={b.percentUsed}
                            alertLevel={b.alertLevel}
                            label={`Ngân sách tổ chức ${b.provider}`}
                            alertTestId={`org-budget-alert-${b.provider}`}
                          />
                        </td>
                        <td data-label="Cập nhật" data-testid={`org-budget-updated-${b.provider}`}>
                          {b.updatedAt ? formatDateTime(b.updatedAt, timezone) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>

          <section data-testid="account-budgets-section" className="stack-sm">
            <h2>Ngân sách theo tài khoản provider</h2>
            {data.accountBudgets.length === 0 ? (
              <EmptyState
                testId="empty-account-budgets"
                title="Chưa có tài khoản provider nào"
                description="Tổ chức chưa có tài khoản provider đang hoạt động."
              />
            ) : (
              <TableWrap label="Ngân sách theo tài khoản provider" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Tài khoản</th>
                      <th>Provider</th>
                      <th>Giấy phép</th>
                      <th>Hạn mức tháng</th>
                      <th>Đã dùng</th>
                      <th>Đã giữ chỗ</th>
                      <th>Tổng cam kết</th>
                      <th>Còn lại</th>
                      <th>Tiến độ &amp; cảnh báo</th>
                      <th>Cập nhật</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.accountBudgets.map((acct: AccountBudgetItem) => (
                      <tr key={acct.slug} data-testid={`account-budget-${acct.slug}`}>
                        <td data-label="Tài khoản">
                          <div className="stack-xs">
                            <strong>{acct.name}</strong>
                            <code className="text-xs muted">{acct.slug}</code>
                          </div>
                        </td>
                        <td data-label="Provider">
                          <code>{acct.provider}</code>
                        </td>
                        <td data-label="Giấy phép">
                          {LICENSE_LABELS[acct.licenseStatus] ?? acct.licenseStatus}
                        </td>
                        <td data-label="Hạn mức tháng" className="tabular-nums">
                          {acct.limitUsdMicros !== null
                            ? formatMicroUsdToUsd(acct.limitUsdMicros)
                            : "Không giới hạn riêng"}
                        </td>
                        <td data-label="Đã dùng" className="tabular-nums">
                          {formatMicroUsdToUsd(acct.usedUsdMicros)}
                        </td>
                        <td data-label="Đã giữ chỗ" className="tabular-nums">
                          {formatMicroUsdToUsd(acct.reservedUsdMicros)}
                        </td>
                        <td data-label="Tổng cam kết" className="tabular-nums">
                          {formatMicroUsdToUsd(acct.totalUsdMicros)}
                        </td>
                        <td data-label="Còn lại" className="tabular-nums">
                          {acct.remainingUsdMicros !== null
                            ? formatMicroUsdToUsd(acct.remainingUsdMicros)
                            : "—"}
                        </td>
                        <td data-label="Tiến độ & cảnh báo">
                          <BudgetProgressCell
                            limitUsdMicros={acct.limitUsdMicros}
                            percentUsed={acct.percentUsed}
                            alertLevel={acct.alertLevel}
                            label={`Ngân sách tài khoản ${acct.slug}`}
                            alertTestId={`account-budget-alert-${acct.slug}`}
                          />
                        </td>
                        <td data-label="Cập nhật" data-testid={`account-budget-updated-${acct.slug}`}>
                          {formatDateTime(acct.updatedAt, timezone)}
                        </td>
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
