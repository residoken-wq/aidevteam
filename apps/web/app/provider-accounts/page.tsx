import type { ProviderAccount } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { EmptyState, TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { MobileCardList } from "../components/responsive-list";
import { ChangeLicenseForm, CreateProviderAccountForm, ProviderAccountRowActions } from "./forms";

export const dynamic = "force-dynamic";

const LICENSE_LABELS: Record<string, string> = {
  approved: "Đã duyệt",
  unverified: "Chưa xác minh",
  prohibited: "Cấm",
};

export default async function ProviderAccountsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: ProviderAccount[] }>(`/provider-accounts?archived=${showArchived ? "true" : "false"}`);
  const canWrite = can(me, "provider_account:write");
  const canLicense = can(me, "provider_account:license");

  return (
    <PageWithCreate
      breadcrumbs={[{ label: "Tổng quan", href: "/dashboard" }, { label: "Tài khoản provider" }]}
      title={`Tài khoản provider${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý tài khoản provider, tham chiếu secret và trạng thái giấy phép."
      createForm={
        data !== null && canWrite ? <CreateProviderAccountForm /> : undefined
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
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem tài khoản provider trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <EmptyState
              testId="empty-provider-accounts"
              title="Chưa có tài khoản provider nào."
              description={
                canWrite
                  ? "Thêm tài khoản provider với secret_ref ở biểu mẫu phía trên để gắn cho agent."
                  : "Chưa có tài khoản provider nào trong tổ chức này."
              }
            />
          ) : (
            <>
              <TableWrap label="Danh sách tài khoản provider" desktopOnly>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Provider</th>
                      <th>Tham chiếu secret</th>
                      <th>Giấy phép</th>
                      <th>Trạng thái</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((a) => (
                      <tr key={a.slug} data-testid={`pa-${a.slug}`}>
                        <td>{a.slug}</td>
                        <td>{a.name}</td>
                        <td>{a.provider}</td>
                        <td>
                          <code>{a.secretRef}</code>
                        </td>
                        <td>
                          <div className="cluster-sm">
                            <span data-testid="license-status">{LICENSE_LABELS[a.licenseStatus] ?? a.licenseStatus}</span>
                            {canLicense && !a.archivedAt ? (
                              <ChangeLicenseForm slug={a.slug} currentStatus={a.licenseStatus} />
                            ) : null}
                          </div>
                        </td>
                        <td>{a.archivedAt ? "Đã lưu trữ" : "Đang dùng"}</td>
                        {canWrite ? <td>{a.archivedAt ? null : <ProviderAccountRowActions slug={a.slug} name={a.name} />}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <MobileCardList
                ariaLabel="Danh sách tài khoản provider"
                testId="provider-accounts-mobile-list"
                items={data.items.map((a) => ({
                  key: a.slug,
                  testId: `pa-${a.slug}-card`,
                  title: `${a.name} (${a.slug})`,
                  badge: (
                    <span className={a.archivedAt ? "badge badge-neutral" : a.licenseStatus === "approved" ? "badge badge-success" : a.licenseStatus === "prohibited" ? "badge badge-danger" : "badge badge-warning"}>
                      {LICENSE_LABELS[a.licenseStatus] ?? a.licenseStatus}
                    </span>
                  ),
                  fields: [
                    { label: "Provider", value: a.provider },
                    { label: "Trạng thái", value: a.archivedAt ? "Đã lưu trữ" : "Đang dùng" },
                  ],
                  details: [
                    { label: "Tham chiếu secret", value: <code>{a.secretRef}</code> },
                  ],
                  actions:
                    !a.archivedAt && (canLicense || canWrite) ? (
                      <>
                        {canLicense ? <ChangeLicenseForm slug={a.slug} currentStatus={a.licenseStatus} /> : null}
                        {canWrite ? <ProviderAccountRowActions slug={a.slug} name={a.name} /> : null}
                      </>
                    ) : undefined,
                }))}
              />
            </>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
