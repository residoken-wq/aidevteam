import {
  shiftUsageMonth,
  USAGE_MONTH_WINDOW,
  type UsageAnalyticsResponse,
  type UsageRequests,
  type UsageTokens,
} from "@aidevteam/contracts";
import Link from "next/link";
import { TableWrap } from "../components/ui";

/**
 * Format integer micro-USD string to USD with 2-4 decimal places using exact BigInt arithmetic.
 * Display rounding only; API values remain unrounded integer micro-USD.
 */
export function formatMicroUsdToUsd(microsStr: string): string {
  const value = BigInt(microsStr);
  const negative = value < 0n;
  const abs = negative ? -value : value;

  let whole = abs / 1_000_000n;
  const rem = abs % 1_000_000n;
  let frac4 = (rem + 50n) / 100n;
  if (frac4 >= 10_000n) {
    whole += 1n;
    frac4 = 0n;
  }

  const padded = frac4.toString().padStart(4, "0");
  const decimals = padded.slice(0, 2) + padded.slice(2).replace(/0+$/, "");
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}$${wholeFormatted}.${decimals}`;
}

function monthIndex(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return y! * 12 + (m! - 1);
}

interface BucketRow {
  key: string;
  requests: UsageRequests;
  tokens: UsageTokens;
  estimated_cost_usd_micros: string;
  reserved_open_usd_micros: string;
}

function UsageBucketTable({
  title,
  keyHeader,
  rows,
  testId,
}: {
  title: string;
  keyHeader: string;
  rows: BucketRow[];
  testId: string;
}) {
  return (
    <section data-testid={testId} className="section-top">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p>Chưa có dữ liệu sử dụng trong tháng này</p>
      ) : (
        <TableWrap label={title}>
          <table>
            <thead>
              <tr>
                <th>{keyHeader}</th>
                <th>Lượt gọi (Hoàn tất / Lỗi / Tạm giữ)</th>
                <th>Input tokens</th>
                <th>Output tokens</th>
                <th>Cache read</th>
                <th>Cache write</th>
                <th>Dòng thiếu token</th>
                <th>Đang tạm giữ (ước tính)</th>
                <th>Chi phí ước tính</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>
                    <code>{r.key}</code>
                  </td>
                  <td>
                    {r.requests.total} ({r.requests.completed} / {r.requests.failed} /{" "}
                    {r.requests.reserved})
                  </td>
                  <td>{r.tokens.input_tokens.toLocaleString("en-US")}</td>
                  <td>{r.tokens.output_tokens.toLocaleString("en-US")}</td>
                  <td>{r.tokens.cache_read_tokens.toLocaleString("en-US")}</td>
                  <td>{r.tokens.cache_write_tokens.toLocaleString("en-US")}</td>
                  <td>{r.tokens.rows_missing_tokens}</td>
                  <td>{formatMicroUsdToUsd(r.reserved_open_usd_micros)}</td>
                  <td>{formatMicroUsdToUsd(r.estimated_cost_usd_micros)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

export interface UsageViewProps {
  data: UsageAnalyticsResponse | null;
  month: string;
  currentMonth: string;
  orgSlug: string | null;
  invalidMonthError?: string | null;
}

export function UsageView({
  data,
  month,
  currentMonth,
  orgSlug,
  invalidMonthError = null,
}: UsageViewProps) {
  const currentIdx = monthIndex(currentMonth);
  const selectedIdx = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? monthIndex(month) : currentIdx;
  const prevMonth = shiftUsageMonth(
    /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : currentMonth,
    -1,
  );
  const nextMonth = shiftUsageMonth(
    /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : currentMonth,
    1,
  );
  const canGoPrev = currentIdx - (selectedIdx - 1) < USAGE_MONTH_WINDOW && selectedIdx - 1 <= currentIdx;
  const canGoNext = selectedIdx + 1 <= currentIdx && currentIdx - (selectedIdx + 1) < USAGE_MONTH_WINDOW;

  return (
    <div className="stack">
      <p className="cluster">
        <Link href="/dashboard">← Tổng quan</Link>
        <Link href="/budgets">Xem ngân sách theo tổ chức &amp; tài khoản →</Link>
      </p>

      <div
        role="status"
        data-testid="usage-estimate-banner"
        className="banner-warning"
      >
        Số tiền là <strong>ước tính</strong> theo bảng giá trong code. Không phải hoá đơn của nhà
        cung cấp. Đối chiếu hoá đơn trên trang quản trị của nhà cung cấp.
      </div>

      <h1>Phân tích usage &amp; chi phí ước tính {orgSlug ? `— ${orgSlug}` : ""}</h1>

      <section
        data-testid="provider-invoice-section"
        className="card-compact mb-4"
      >
        <h2>Hoá đơn nhà cung cấp</h2>
        <p data-testid="provider-invoice-status">
          Trạng thái: <strong>Chưa nhập</strong>
        </p>
        {data ? <p>{data.invoice.note}</p> : null}
      </section>

      {invalidMonthError ? (
        <section role="alert" data-testid="usage-invalid-month">
          <p>{invalidMonthError}</p>
          <p>
            <Link href="/usage">Quay về tháng hiện tại ({currentMonth})</Link>
          </p>
        </section>
      ) : data === null ? (
        <p role="status">
          Bạn chưa có quyền xem phân tích usage trong tổ chức này (cần quyền{" "}
          <code>provider_account:read</code>).
        </p>
      ) : (
        <>
          <nav
            aria-label="Chọn tháng"
            className="cluster mb-4"
          >
            {canGoPrev ? (
              <Link href={`/usage?month=${prevMonth}`} data-testid="usage-prev-month">
                ← Tháng trước ({prevMonth})
              </Link>
            ) : (
              <span aria-disabled="true" className="muted">← Tháng trước (ngoài phạm vi 24 tháng)</span>
            )}
            <strong>
              Tháng {data.month} ({data.timezone})
            </strong>
            {canGoNext ? (
              <Link href={`/usage?month=${nextMonth}`} data-testid="usage-next-month">
                Tháng sau ({nextMonth}) →
              </Link>
            ) : (
              <span aria-disabled="true" className="muted">Tháng sau →</span>
            )}
          </nav>

          <p>
            <small className="muted">
              Khoảng UTC: <code>{data.range_utc.from}</code> → <code>{data.range_utc.to}</code> ·
              Cơ sở tính: <code>{data.basis}</code>
            </small>
          </p>

          <section
            data-testid="usage-summary-cards"
            className="grid mt-4"
          >
            <article className="card-compact">
              <h3>Chi phí ước tính</h3>
              <p data-testid="summary-estimated-cost">
                <strong className="tabular-nums">{formatMicroUsdToUsd(data.totals.estimated_cost_usd_micros)}</strong>
              </p>
              <p>
                <small className="muted">Từ các lượt đã hoàn tất và lỗi có ghi nhận chi phí</small>
              </p>
            </article>

            <article className="card-compact">
              <h3>Đang tạm giữ (ước tính)</h3>
              <p data-testid="summary-reserved-open">
                <strong className="tabular-nums">{formatMicroUsdToUsd(data.totals.reserved_open_usd_micros)}</strong>
              </p>
              <p>
                <small className="muted">Từ {data.totals.requests.reserved} lượt trạng thái reserved</small>
              </p>
            </article>

            <article className="card-compact">
              <h3>Tổng lượt gọi</h3>
              <p data-testid="summary-total-requests">
                <strong className="tabular-nums">{data.totals.requests.total}</strong>
              </p>
              <p>
                <small className="muted">
                  Hoàn tất: {data.totals.requests.completed} · Lỗi: {data.totals.requests.failed} ·
                  Tạm giữ: {data.totals.requests.reserved}
                </small>
              </p>
            </article>

            <article className="card-compact">
              <h3>Token đã ghi nhận</h3>
              <p data-testid="summary-tokens">
                Input: <strong className="tabular-nums">{data.totals.tokens.input_tokens.toLocaleString("en-US")}</strong> ·
                Output: <strong className="tabular-nums">{data.totals.tokens.output_tokens.toLocaleString("en-US")}</strong>
              </p>
              <p>
                <small className="muted">
                  Cache read: {data.totals.tokens.cache_read_tokens.toLocaleString("en-US")} · Cache
                  write: {data.totals.tokens.cache_write_tokens.toLocaleString("en-US")} · Dòng
                  thiếu token: {data.totals.tokens.rows_missing_tokens}
                </small>
              </p>
            </article>
          </section>

          <p className="mt-3">
            <small className="muted">
              Chú thích làm tròn hiển thị: số tiền USD hiển thị được làm tròn 2–4 chữ số thập phân
              từ giá trị micro-USD (1 USD = 1,000,000 micro-USD); API trả số nguyên micro-USD không
              làm tròn.
            </small>
          </p>

          <section
            data-testid="usage-budget-section"
            className="card-compact mt-4"
          >
            <h2>Trần chi tiêu tháng</h2>
            {data.budget.monthly_usd === null ? (
              <>
                <p data-testid="budget-uncapped">
                  <strong>Chưa cấu hình trần</strong>
                </p>
                <p className="tabular-nums">
                  Đã dùng ước tính: {formatMicroUsdToUsd(data.budget.used_estimated_usd_micros)} ·
                  Đang tạm giữ: {formatMicroUsdToUsd(data.budget.reserved_open_usd_micros)}
                </p>
              </>
            ) : (
              <SharedBudgetSummary
                monthlyUsd={data.budget.monthly_usd}
                usedMicros={data.budget.used_estimated_usd_micros}
                reservedMicros={data.budget.reserved_open_usd_micros}
              />
            )}
          </section>

          <UsageBucketTable
            title="Theo mục đích"
            keyHeader="Mục đích"
            testId="usage-by-purpose"
            rows={data.by_purpose.map((p) => ({
              key: p.purpose,
              requests: p.requests,
              tokens: p.tokens,
              estimated_cost_usd_micros: p.estimated_cost_usd_micros,
              reserved_open_usd_micros: p.reserved_open_usd_micros,
            }))}
          />

          <UsageBucketTable
            title="Theo model"
            keyHeader="Model"
            testId="usage-by-model"
            rows={data.by_model.map((m) => ({
              key: m.model,
              requests: m.requests,
              tokens: m.tokens,
              estimated_cost_usd_micros: m.estimated_cost_usd_micros,
              reserved_open_usd_micros: m.reserved_open_usd_micros,
            }))}
          />

          <section data-testid="usage-daily" className="section-top">
            <h2>Theo ngày ({data.timezone})</h2>
            {data.daily.length === 0 ? (
              <p>Chưa có dữ liệu theo ngày trong tháng này</p>
            ) : (
              <TableWrap label={`Usage theo ngày (${data.timezone})`}>
                <table>
                  <thead>
                    <tr>
                      <th>Ngày</th>
                      <th>Lượt gọi (Hoàn tất / Lỗi / Tạm giữ)</th>
                      <th>Chi phí ước tính</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.daily.map((d) => (
                      <tr key={d.date}>
                        <td>
                          <code>{d.date}</code>
                        </td>
                        <td>
                          {d.requests.total} ({d.requests.completed} / {d.requests.failed} /{" "}
                          {d.requests.reserved})
                        </td>
                        <td>{formatMicroUsdToUsd(d.estimated_cost_usd_micros)}</td>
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

function SharedBudgetSummary({
  monthlyUsd,
  usedMicros,
  reservedMicros,
}: {
  monthlyUsd: number;
  usedMicros: string;
  reservedMicros: string;
}) {
  const capMicros = BigInt(Math.round(monthlyUsd * 1_000_000));
  return (
    <div data-testid="budget-shared">
      <p>
        Trần cấu hình (chung cho mọi tổ chức): <strong className="tabular-nums">{formatMicroUsdToUsd(capMicros.toString())}</strong>
      </p>
      <p>
        Tổ chức này đã dùng ước tính: <strong className="tabular-nums">{formatMicroUsdToUsd(usedMicros)}</strong> · Đang tạm giữ:{" "}
        <strong className="tabular-nums">{formatMicroUsdToUsd(reservedMicros)}</strong>
      </p>
      <p>
        <small className="muted">
          Trần được tính trên tổng chi tiêu của mọi tổ chức, nên trang này không hiển thị phần trần còn lại.
        </small>
      </p>
    </div>
  );
}
