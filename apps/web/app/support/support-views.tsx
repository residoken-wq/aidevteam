import type {
  SupportEnvironment,
  SupportProduct,
  SupportProductEnvironment,
  SupportProductRelease,
  SupportProductStatus,
} from "@aidevteam/contracts";
import Link from "next/link";
import { EmptyState, PageHeader, TableWrap } from "../components/ui";
import { MobileCardList } from "../components/responsive-list";

export interface SupportProductWithEnvCount {
  product: SupportProduct;
  environmentCount: number | null;
}

export interface SupportListViewProps {
  orgSlug: string | null;
  canRead: boolean;
  items: readonly SupportProductWithEnvCount[] | null;
  showArchived: boolean;
}

export interface SupportDetailViewProps {
  product: SupportProduct;
  environments: readonly SupportProductEnvironment[];
  releasesByEnv: Partial<Record<SupportEnvironment, readonly SupportProductRelease[]>>;
  canWrite?: boolean;
  canViewTickets?: boolean;
}

const PRODUCT_STATUS_LABELS: Record<SupportProductStatus, string> = {
  active: "Đang bật",
  disabled: "Đã tắt",
  archived: "Đã lưu trữ",
};

const PRODUCT_STATUS_BADGE: Record<SupportProductStatus, string> = {
  active: "badge badge-success",
  disabled: "badge badge-warning",
  archived: "badge badge-neutral",
};

function shortDigest(digest: string): string {
  return digest.length > 19 ? `${digest.slice(0, 19)}…` : digest;
}

export function formatUtcAndVn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const vn = d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  return `${d.toISOString()} (${vn} UTC+7)`;
}

export function SupportProductNav({
  slug,
  activeTab,
  canViewTickets,
}: {
  slug: string;
  activeTab: "overview" | "kb" | "tickets";
  canViewTickets: boolean;
}) {
  const encodedSlug = encodeURIComponent(slug);
  return (
    <nav aria-label="Điều hướng sản phẩm hỗ trợ" className="tabs-nav">
      <Link
        href={`/support/${encodedSlug}`}
        className={activeTab === "overview" ? "active-link" : undefined}
        aria-current={activeTab === "overview" ? "page" : undefined}
        data-testid="support-nav-overview"
      >
        Tổng quan
      </Link>
      <Link
        href={`/support/${encodedSlug}/kb`}
        className={activeTab === "kb" ? "active-link" : undefined}
        aria-current={activeTab === "kb" ? "page" : undefined}
        data-testid="support-nav-kb"
      >
        Tài liệu KB
      </Link>
      {canViewTickets ? (
        <Link
          href={`/support/${encodedSlug}/tickets`}
          className={activeTab === "tickets" ? "active-link" : undefined}
          aria-current={activeTab === "tickets" ? "page" : undefined}
          data-testid="support-nav-tickets"
        >
          Ticket
        </Link>
      ) : null}
    </nav>
  );
}

function hasConfiguredSecretRef(secretRef: string | null | undefined): boolean {
  return typeof secretRef === "string" && secretRef.trim().length > 0;
}

function SupportGatewayBanner() {
  return (
    <p role="status" className="banner-info" data-testid="support-gateway-note">
      Gateway hỗ trợ đang tắt mặc định (<code>SUPPORT_GATEWAY_ENABLED</code>).
    </p>
  );
}

/**
 * Read-only list view for Support Product Registry (P8-02C).
 * Contains no write forms or mutation buttons.
 */
export function SupportListView({
  orgSlug,
  canRead,
  items,
  showArchived,
}: SupportListViewProps) {
  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[{ label: "Tổng quan", href: "/dashboard" }, { label: "Hỗ trợ khách hàng" }]}
        title={`Hỗ trợ khách hàng${orgSlug ? ` — ${orgSlug}` : ""}`}
        subtitle="Danh mục sản phẩm hỗ trợ, môi trường phát hành và tài liệu KB."
        actions={
          canRead && items !== null ? (
            showArchived ? (
              <Link href="/support" className="btn btn-secondary btn-sm">
                Ẩn mục đã lưu trữ
              </Link>
            ) : (
              <Link href="/support?archived=true" className="btn btn-secondary btn-sm">
                Hiện cả mục đã lưu trữ
              </Link>
            )
          ) : null
        }
      />

      <SupportGatewayBanner />

      {!canRead || items === null ? (
        <p role="status">Bạn chưa có quyền xem sản phẩm hỗ trợ trong tổ chức này.</p>
      ) : (
        <>
          {items.length === 0 ? (
            <EmptyState
              testId="support-products-empty"
              title="Chưa có sản phẩm hỗ trợ nào."
              description="Sản phẩm hỗ trợ được liên kết từ dự án trong tổ chức."
            />
          ) : (
            <>
              <TableWrap label="Danh sách sản phẩm hỗ trợ" desktopOnly>
                <table>
                  <thead>
                    <tr>
                      <th>Dự án</th>
                      <th>Mã sản phẩm</th>
                      <th>Tên</th>
                      <th>Trạng thái</th>
                      <th className="num">Số environment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map(({ product, environmentCount }) => (
                      <tr key={product.id} data-testid={`support-product-${product.project_slug}`}>
                        <td>
                          <Link href={`/support/${encodeURIComponent(product.project_slug)}`}>
                            <code>{product.project_slug}</code>
                          </Link>
                        </td>
                        <td>
                          <code>{product.product_slug}</code>
                        </td>
                        <td>
                          <Link href={`/support/${encodeURIComponent(product.project_slug)}`}>
                            {product.display_name}
                          </Link>
                        </td>
                        <td>
                          <span className={PRODUCT_STATUS_BADGE[product.status]}>
                            {PRODUCT_STATUS_LABELS[product.status]} ({product.status})
                          </span>
                        </td>
                        <td className="num">{environmentCount ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <MobileCardList
                ariaLabel="Danh sách sản phẩm hỗ trợ"
                testId="support-products-mobile-list"
                items={items.map(({ product, environmentCount }) => ({
                  key: product.id,
                  testId: `support-product-${product.project_slug}-card`,
                  title: (
                    <Link href={`/support/${encodeURIComponent(product.project_slug)}`}>
                      {product.display_name}
                    </Link>
                  ),
                  badge: (
                    <span className={PRODUCT_STATUS_BADGE[product.status]}>
                      {PRODUCT_STATUS_LABELS[product.status]}
                    </span>
                  ),
                  fields: [
                    { label: "Dự án", value: <code>{product.project_slug}</code> },
                    { label: "Mã sản phẩm", value: <code>{product.product_slug}</code> },
                    { label: "Environments", value: environmentCount ?? "—" },
                  ],
                  actions: (
                    <Link
                      href={`/support/${encodeURIComponent(product.project_slug)}`}
                      className="btn btn-secondary btn-sm"
                    >
                      Chi tiết
                    </Link>
                  ),
                }))}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Read-only detail view for a single Support Product, its environments, and releases (P8-02C).
 * Secret references are never rendered in HTML — only configured/unconfigured status is shown.
 */
export function SupportDetailView({
  product,
  environments,
  releasesByEnv,
  canViewTickets = false,
}: SupportDetailViewProps) {
  return (
    <div className="stack">
      <PageHeader
        title={`Sản phẩm hỗ trợ — ${product.display_name}`}
        actions={
          <Link href="/support" className="btn btn-secondary btn-sm">
            ← Hỗ trợ khách hàng
          </Link>
        }
      />

      <SupportProductNav slug={product.project_slug} activeTab="overview" canViewTickets={canViewTickets} />

      <SupportGatewayBanner />

      <section className="section-block card stack-sm" data-testid="support-product-info">
        <h2>Thông tin sản phẩm</h2>
        <dl>
          <dt>Dự án</dt>
          <dd>
            <code>{product.project_slug}</code>
          </dd>
          <dt>Mã sản phẩm</dt>
          <dd>
            <code>{product.product_slug}</code>
          </dd>
          <dt>Tên hiển thị</dt>
          <dd>{product.display_name}</dd>
          <dt>Trạng thái</dt>
          <dd>
            <span className={PRODUCT_STATUS_BADGE[product.status]}>
              {PRODUCT_STATUS_LABELS[product.status]} ({product.status})
            </span>
          </dd>
          <dt>Ngày tạo</dt>
          <dd>{formatUtcAndVn(product.created_at)}</dd>
          <dt>Cập nhật lần cuối</dt>
          <dd>{formatUtcAndVn(product.updated_at)}</dd>
        </dl>
      </section>

      <section className="section-block" data-testid="support-environments-section">
        <h2>Môi trường (Environment)</h2>
        {environments.length === 0 ? (
          <p>Chưa cấu hình môi trường nào.</p>
        ) : (
          <TableWrap label="Danh sách môi trường hỗ trợ">
            <table>
              <thead>
                <tr>
                  <th>Environment</th>
                  <th>Allowed origins</th>
                  <th>Publishable key ID</th>
                  <th>Trạng thái</th>
                  <th>Secret xác thực danh tính</th>
                </tr>
              </thead>
              <tbody>
                {environments.map((env) => (
                  <tr key={env.id} data-testid={`support-env-${env.environment}`}>
                    <td>
                      <code>{env.environment}</code>
                    </td>
                    <td>
                      {env.allowed_origins.length === 0 ? (
                        "—"
                      ) : (
                        <ul className="list-plain">
                          {env.allowed_origins.map((origin) => (
                            <li key={origin}>
                              <code>{origin}</code>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td>
                      <code>{env.publishable_key_id}</code>
                    </td>
                    <td>
                      <span className={PRODUCT_STATUS_BADGE[product.status]}>
                        {PRODUCT_STATUS_LABELS[product.status]}
                      </span>
                    </td>
                    <td data-testid={`support-env-${env.environment}-secret-status`}>
                      {hasConfiguredSecretRef(env.identity_verification_secret_ref)
                        ? "Đã cấu hình"
                        : "Chưa cấu hình"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>

      <section className="section-block stack" data-testid="support-releases-section">
        <h2>Release theo môi trường</h2>
        {environments.length === 0 ? (
          <p>Chưa có môi trường để hiển thị release.</p>
        ) : (
          environments.map((env) => {
            const releases = releasesByEnv[env.environment] ?? [];
            return (
              <div
                key={env.id}
                className="stack-sm"
                data-testid={`support-releases-${env.environment}`}
              >
                <h3>Môi trường {env.environment}</h3>
                {releases.length === 0 ? (
                  <p>Chưa có release nào được đăng ký cho môi trường {env.environment}.</p>
                ) : (
                  <TableWrap label={`Danh sách release môi trường ${env.environment}`}>
                    <table>
                      <thead>
                        <tr>
                          <th>Phiên bản</th>
                          <th>Release manifest digest</th>
                          <th>Ngày tạo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {releases.map((rel) => (
                          <tr key={rel.id} data-testid={`support-release-${rel.id}`}>
                            <td>
                              <code>{rel.release_version}</code>
                            </td>
                            <td>
                              {rel.release_manifest_digest ? (
                                <code title={rel.release_manifest_digest}>
                                  {shortDigest(rel.release_manifest_digest)}
                                </code>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>{formatUtcAndVn(rel.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
