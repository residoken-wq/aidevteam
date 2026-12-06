import {
  shiftUsageMonth,
  USAGE_MONTH_WINDOW,
  type UsageAnalyticsResponse,
  type UsageRequests,
  type UsageTokens,
} from "@aidevteam/contracts";
import Link from "next/link";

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
    <section data-testid={testId} style={{ marginTop: "1.5rem" }}>
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p>Chưa có dữ liệu sử dụng trong tháng này</p>
      ) : (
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
    <div>
      <p>
        <Link href="/dashboard">← Tổng quan</Link>
      </p>

      <div
        role="status"
        data-testid="usage-estimate-banner"
        style={{
          border: "1px solid #d4a72c",
          backgroundColor: "#fff8c5",
          borderRadius: "6px",
          padding: "0.75rem 1rem",
          marginBottom: "1rem",
        }}
      >
        Số tiền là <strong>ước tính</strong> theo bảng giá trong code. Không phải hoá đơn của nhà
        cung cấp. Đối chiếu hoá đơn trên trang quản trị của nhà cung cấp.
      </div>

      <h1>Phân tích usage &amp; chi phí ước tính {orgSlug ? `— ${orgSlug}` : ""}</h1>

      <section
        data-testid="provider-invoice-section"
        style={{
          border: "1px solid #d0d7de",
          borderRadius: "6px",
          padding: "0.75rem 1rem",
          marginBottom: "1rem",
        }}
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
            style={{
              display: "flex",
              gap: "1rem",
              alignItems: "center",
              flexWrap: "wrap",
              marginBottom: "1rem",
            }}
          >
            {canGoPrev ? (
              <Link href={`/usage?month=${prevMonth}`} data-testid="usage-prev-month">
                ← Tháng trước ({prevMonth})
              </Link>
            ) : (
              <span aria-disabled="true">← Tháng trước (ngoài phạm vi 24 tháng)</span>
            )}
            <strong>
              Tháng {data.month} ({data.timezone})
            </strong>
            {canGoNext ? (
              <Link href={`/usage?month=${nextMonth}`} data-testid="usage-next-month">
                Tháng sau ({nextMonth}) →
              </Link>
            ) : (
              <span aria-disabled="true">Tháng sau →</span>
            )}
          </nav>

          <p>
            <small>
              Khoảng UTC: <code>{data.range_utc.from}</code> → <code>{data.range_utc.to}</code> ·
              Cơ sở tính: <code>{data.basis}</code>
            </small>
          </p>

          <section
            data-testid="usage-summary-cards"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "1rem",
              marginTop: "1rem",
            }}
          >
            <article
              style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }}
            >
              <h3>Chi phí ước tính</h3>
              <p data-testid="summary-estimated-cost">
                <strong>{formatMicroUsdToUsd(data.totals.estimated_cost_usd_micros)}</strong>
              </p>
              <p>
                <small>Từ các lượt đã hoàn tất và lỗi có ghi nhận chi phí</small>
              </p>
            </article>

            <article
              style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }}
            >
              <h3>Đang tạm giữ (ước tính)</h3>
              <p data-testid="summary-reserved-open">
                <strong>{formatMicroUsdToUsd(data.totals.reserved_open_usd_micros)}</strong>
              </p>
              <p>
                <small>Từ {data.totals.requests.reserved} lượt trạng thái reserved</small>
              </p>
            </article>

            <article
              style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }}
            >
              <h3>Tổng lượt gọi</h3>
              <p data-testid="summary-total-requests">
                <strong>{data.totals.requests.total}</strong>
              </p>
              <p>
                <small>
                  Hoàn tất: {data.totals.requests.completed} · Lỗi: {data.totals.requests.failed} ·
                  Tạm giữ: {data.totals.requests.reserved}
                </small>
              </p>
            </article>

            <article
              style={{ border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem" }}
            >
              <h3>Token đã ghi nhận</h3>
              <p data-testid="summary-tokens">
                Input: <strong>{data.totals.tokens.input_tokens.toLocaleString("en-US")}</strong> ·
                Output: <strong>{data.totals.tokens.output_tokens.toLocaleString("en-US")}</strong>
              </p>
              <p>
                <small>
                  Cache read: {data.totals.tokens.cache_read_tokens.toLocaleString("en-US")} · Cache
                  write: {data.totals.tokens.cache_write_tokens.toLocaleString("en-US")} · Dòng
                  thiếu token: {data.totals.tokens.rows_missing_tokens}
                </small>
              </p>
            </article>
          </section>

          <p style={{ marginTop: "0.75rem" }}>
            <small>
              Chú thích làm tròn hiển thị: số tiền USD hiển thị được làm tròn 2–4 chữ số thập phân
              từ giá trị micro-USD (1 USD = 1,000,000 micro-USD); API trả số nguyên micro-USD không
              làm tròn.
            </small>
          </p>

          <section
            data-testid="usage-budget-section"
            style={{
              border: "1px solid #d0d7de",
              borderRadius: "6px",
              padding: "0.75rem 1rem",
              marginTop: "1rem",
            }}
          >
            <h2>Trần chi tiêu tháng</h2>
            {data.budget.monthly_usd === null ? (
              <>
                <p data-testid="budget-uncapped">
                  <strong>Chưa cấu hình trần</strong>
                </p>
                <p>
                  Đã dùng ước tính: {formatMicroUsdToUsd(data.budget.used_estimated_usd_micros)} ·
                  Đang tạm giữ: {formatMicroUsdToUsd(data.budget.reserved_open_usd_micros)}
                </p>
              </>
            ) : (
              <BudgetProgressBar
                monthlyUsd={data.budget.monthly_usd}
                usedMicros={data.budget.used_estimated_usd_micros}
                reservedMicros={data.budget.reserved_open_usd_micros}
                remainingMicros={data.budget.remaining_usd_micros ?? "0"}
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

          <section data-testid="usage-daily" style={{ marginTop: "1.5rem" }}>
            <h2>Theo ngày ({data.timezone})</h2>
            {data.daily.length === 0 ? (
              <p>Chưa có dữ liệu theo ngày trong tháng này</p>
            ) : (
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
            )}
          </section>
        </>
      )}
    </div>
  );
}

function BudgetProgressBar({
  monthlyUsd,
  usedMicros,
  reservedMicros,
  remainingMicros,
}: {
  monthlyUsd: number;
  usedMicros: string;
  reservedMicros: string;
  remainingMicros: string;
}) {
  const capMicros = BigInt(Math.round(monthlyUsd * 1_000_000));
  const committedMicros = BigInt(usedMicros) + BigInt(reservedMicros);
  const rawPct = capMicros > 0n ? Number((committedMicros * 100n) / capMicros) : 0;
  const pct = Math.max(0, Math.min(100, rawPct));

  return (
    <div>
      <p>
        Trần cấu hình: <strong>{formatMicroUsdToUsd(capMicros.toString())}</strong> · Đã dùng ước
        tính: <strong>{formatMicroUsdToUsd(usedMicros)}</strong> · Đang tạm giữ:{" "}
        <strong>{formatMicroUsdToUsd(reservedMicros)}</strong> · Còn lại ước tính:{" "}
        <strong>{formatMicroUsdToUsd(remainingMicros)}</strong>
      </p>
      <div
        role="progressbar"
        aria-label="Mức sử dụng trần chi tiêu tháng ước tính"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{
          width: "100%",
          height: "12px",
          backgroundColor: "#eaeef2",
          borderRadius: "6px",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            backgroundColor: pct >= 90 ? "#cf222e" : "#0969da",
          }}
        />
      </div>
    </div>
  );
}
