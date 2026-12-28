import type {
  SupportEnvironment,
  SupportProduct,
  SupportProductConnectorConfig,
  SupportProductEnvironment,
  SupportProductRelease,
  SupportProductStatus,
} from "@aidevteam/contracts";
import { SupportEnvironmentSchema } from "@aidevteam/contracts";
import Link from "next/link";
import { formatUtcAndTimezone } from "../../lib/datetime";
import { EmptyState, PageHeader, TableWrap } from "../components/ui";
import {
  CreateSupportEnvironmentForm,
  CreateSupportProductForm,
  EditSupportEnvironmentForm,
  EditSupportProductForm,
  RegisterSupportReleaseForm,
  SentryConnectorConfigForm,
} from "./support-config-forms";

export interface SupportProductWithEnvCount {
  product: SupportProduct;
  environmentCount: number | null;
}

export interface SupportListViewProps {
  orgSlug: string | null;
  canRead: boolean;
  items: readonly SupportProductWithEnvCount[] | null;
  showArchived: boolean;
  /** P8-UI-02: active projects without a support product, shown only to support_product:write callers. */
  projectsWithoutProduct?: readonly { slug: string; name: string }[] | null;
}

export interface SupportDetailViewProps {
  product: SupportProduct;
  environments: readonly SupportProductEnvironment[];
  releasesByEnv: Partial<Record<SupportEnvironment, readonly SupportProductRelease[]>>;
  canWrite?: boolean;
  canViewTickets?: boolean;
  timezone?: string | null;
  sentryConnectorsEnabled?: boolean;
  sentryConnectorByEnv?: Partial<Record<SupportEnvironment, SupportProductConnectorConfig | null>>;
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

export function formatUtcAndVn(iso: string, timezone?: string | null): string {
  return formatUtcAndTimezone(iso, timezone);
}

export function SupportProductNav({
  slug,
  activeTab,
  canViewTickets,
  canViewProposals,
}: {
  slug: string;
  activeTab: "overview" | "kb" | "kb-proposals" | "tickets";
  canViewTickets: boolean;
  canViewProposals?: boolean;
}) {
  const showProposals = canViewProposals ?? canViewTickets;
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
      {showProposals ? (
        <Link
          href={`/support/${encodedSlug}/kb/proposals`}
          className={activeTab === "kb-proposals" ? "active-link" : undefined}
          aria-current={activeTab === "kb-proposals" ? "page" : undefined}
          data-testid="support-nav-kb-proposals"
        >
          Đề xuất sửa KB
        </Link>
      ) : null}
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
 * List view for Support Product Registry (P8-02C).
 * Contains no write forms or mutation buttons; writers (P8-UI-02) additionally get links to
 * set up a support product for projects that do not have one yet.
 */
export function SupportListView({
  orgSlug,
  canRead,
  items,
  showArchived,
  projectsWithoutProduct = null,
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
              <TableWrap label="Danh sách sản phẩm hỗ trợ" responsive>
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
                        <td data-label="Dự án">
                          <Link href={`/support/${encodeURIComponent(product.project_slug)}`}>
                            <code>{product.project_slug}</code>
                          </Link>
                        </td>
                        <td data-label="Mã sản phẩm">
                          <code>{product.product_slug}</code>
                        </td>
                        <td data-label="Tên">
                          <Link href={`/support/${encodeURIComponent(product.project_slug)}`}>
                            {product.display_name}
                          </Link>
                        </td>
                        <td data-label="Trạng thái">
                          <span className={PRODUCT_STATUS_BADGE[product.status]}>
                            {PRODUCT_STATUS_LABELS[product.status]} ({product.status})
                          </span>
                        </td>
                        <td data-label="Số environment" className="num">{environmentCount ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
          )}
          {projectsWithoutProduct && projectsWithoutProduct.length > 0 ? (
            <section className="section-block card stack-sm" data-testid="support-setup-section">
              <h2>Dự án chưa có sản phẩm hỗ trợ</h2>
              <ul className="list-plain">
                {projectsWithoutProduct.map((p) => (
                  <li key={p.slug} data-testid={`support-setup-${p.slug}`}>
                    <code>{p.slug}</code> — {p.name}:{" "}
                    <Link href={`/support/${encodeURIComponent(p.slug)}`}>Tạo sản phẩm hỗ trợ</Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * Shown on /support/[slug] when the project exists but has no support product yet and the
 * caller has support_product:write (P8-UI-02). Readers keep the 404 behaviour.
 */
export function SupportCreateView({ projectSlug }: { projectSlug: string }) {
  return (
    <div className="stack">
      <p>
        <Link href="/support">← Hỗ trợ khách hàng</Link>
      </p>
      <h1>Hỗ trợ khách hàng — dự án {projectSlug}</h1>

      <SupportGatewayBanner />

      <p role="status" data-testid="support-product-missing">
        Dự án <code>{projectSlug}</code> chưa có sản phẩm hỗ trợ.
      </p>
      <CreateSupportProductForm projectSlug={projectSlug} />
    </div>
  );
}

/**
 * Detail view for a single Support Product, its environments, and releases (P8-02C).
 * Read-only unless canWrite (support_product:write, P8-UI-02) and the product is not archived.
 * Secret references are never rendered in HTML — only configured/unconfigured status is shown.
 */
export function SupportDetailView({
  product,
  environments,
  releasesByEnv,
  canWrite = false,
  canViewTickets = false,
  timezone,
  sentryConnectorsEnabled = false,
  sentryConnectorByEnv = {},
}: SupportDetailViewProps) {
  const showForms = canWrite && product.status !== "archived";
  const configured = new Set(environments.map((e) => e.environment));
  const availableEnvironments = SupportEnvironmentSchema.options.filter((e) => !configured.has(e));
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
          <dd>{formatUtcAndVn(product.created_at, timezone)}</dd>
          <dt>Cập nhật lần cuối</dt>
          <dd>{formatUtcAndVn(product.updated_at, timezone)}</dd>
        </dl>
        {showForms ? <EditSupportProductForm product={product} /> : null}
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
        {showForms ? (
          <div className="stack" data-testid="support-env-forms">
            {environments.map((env) => (
              <EditSupportEnvironmentForm key={env.id} projectSlug={product.project_slug} environment={env} />
            ))}
            <CreateSupportEnvironmentForm
              projectSlug={product.project_slug}
              availableEnvironments={availableEnvironments}
            />
          </div>
        ) : null}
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
                            <td>{formatUtcAndVn(rel.created_at, timezone)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
                {showForms ? (
                  <RegisterSupportReleaseForm projectSlug={product.project_slug} environment={env.environment} />
                ) : null}
              </div>
            );
          })
        )}
      </section>

      <section className="section-block stack" data-testid="support-connectors-section">
        <h2>Connector Sentry</h2>
        {!sentryConnectorsEnabled ? (
          <p role="status" className="banner-info" data-testid="support-sentry-connectors-disabled">
            Connector chưa bật trên máy chủ (<code>SUPPORT_EVIDENCE_CONNECTORS_ENABLED</code>).
          </p>
        ) : environments.length === 0 ? (
          <p>Chưa có môi trường để cấu hình connector.</p>
        ) : (
          environments.map((env) => {
            const cfg = sentryConnectorByEnv[env.environment] ?? null;
            return (
              <div
                key={env.id}
                className="card stack-sm"
                data-testid={`support-sentry-connector-${env.environment}`}
              >
                <h3>Connector Sentry — {env.environment}</h3>
                {cfg === null ? (
                  <p className="text-sm muted" data-testid={`support-sentry-unconfigured-${env.environment}`}>
                    Chưa cấu hình Connector Sentry cho môi trường {env.environment}.
                  </p>
                ) : (
                  <dl className="detail-dl">
                    <dt>Trạng thái (enabled)</dt>
                    <dd>
                      <span
                        className={cfg.enabled ? "badge badge-success" : "badge badge-neutral"}
                        data-testid={`support-sentry-enabled-${env.environment}`}
                      >
                        {cfg.enabled ? "Đang bật (true)" : "Đang tắt (false)"}
                      </span>
                    </dd>
                    <dt>API Base URL</dt>
                    <dd>
                      <code data-testid={`support-sentry-api-base-url-${env.environment}`}>
                        {cfg.api_base_url}
                      </code>
                    </dd>
                    <dt>Sentry Org Slug</dt>
                    <dd>
                      <code data-testid={`support-sentry-org-slug-${env.environment}`}>
                        {cfg.provider_org_slug ?? "—"}
                      </code>
                    </dd>
                    <dt>Sentry Project Ref</dt>
                    <dd>
                      <code data-testid={`support-sentry-project-ref-${env.environment}`}>
                        {cfg.provider_project_ref}
                      </code>
                    </dd>
                    <dt>Sentry Environment</dt>
                    <dd>
                      <code data-testid={`support-sentry-provider-env-${env.environment}`}>
                        {cfg.provider_environment ?? "—"}
                      </code>
                    </dd>
                    <dt>Read Token Secret Ref</dt>
                    <dd>
                      <code data-testid={`support-sentry-secret-ref-${env.environment}`}>
                        {cfg.read_token_secret_ref}
                      </code>
                    </dd>
                    <dt>Cập nhật lần cuối</dt>
                    <dd>{formatUtcAndVn(cfg.updated_at, timezone)}</dd>
                  </dl>
                )}
                {showForms ? (
                  <SentryConnectorConfigForm
                    productId={product.id}
                    environment={env}
                    currentConfig={cfg}
                  />
                ) : null}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
