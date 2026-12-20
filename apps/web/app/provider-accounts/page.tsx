import type { ProviderAccount } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { GuidedEmptyState } from "../../lib/empty-state";
import { TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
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
      breadcrumbs={[...homeCrumb(me), { label: "Tài khoản provider" }]}
      title={`Tài khoản provider${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý tài khoản provider, tham chiếu secret và trạng thái giấy phép."
      createForm={
        data !== null && canWrite ? (
          <div id="create-provider-account-form">
            <CreateProviderAccountForm />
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
        Tài khoản provider là tài khoản dịch vụ AI (Claude, …) mà agent dùng; hệ thống chỉ lưu tham chiếu secret.
      </p>
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem tài khoản provider trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <GuidedEmptyState
              testId="empty-provider-accounts"
              title="Chưa có tài khoản provider nào."
              description="Thêm tài khoản provider với tham chiếu secret ở biểu mẫu phía trên để gắn cho agent."
              readonlyDescription="Chưa có tài khoản provider nào trong tổ chức này."
              actionHref="#create-provider-account-form"
              actionLabel="Thêm tài khoản provider"
              canAction={canWrite}
            />
          ) : (
            <>
              <p className="field-hint">
                <strong>Giấy phép:</strong> <code>Đã duyệt</code> mới gắn được vào agent; <code>Chưa xác minh</code> hoặc <code>Cấm</code> thì agent không dùng được. Việc duyệt là quyết định của người có thẩm quyền (thứ tự: tạo tài khoản provider → duyệt giấy phép → gắn vào agent).
              </p>
              <TableWrap label="Danh sách tài khoản provider" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Provider</th>
                      <th className="col-secondary">Tham chiếu secret</th>
                      <th title="Đã duyệt mới gắn được vào agent; Chưa xác minh hoặc Cấm thì agent không dùng được. Việc duyệt là quyết định của người có thẩm quyền.">Giấy phép</th>
                      <th>Trạng thái</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((a) => (
                      <tr key={a.slug} data-testid={`pa-${a.slug}`}>
                        <td data-label="Mã">{a.slug}</td>
                        <td data-label="Tên">{a.name}</td>
                        <td data-label="Provider">{a.provider}</td>
                        <td data-label="Tham chiếu secret" className="col-secondary">
                          <code data-capture-mask="">{a.secretRef}</code>
                        </td>
                        <td data-label="Giấy phép">
                          <div className="cluster-sm">
                            <span data-testid="license-status">{LICENSE_LABELS[a.licenseStatus] ?? a.licenseStatus}</span>
                            {canLicense && !a.archivedAt ? (
                              <ChangeLicenseForm slug={a.slug} currentStatus={a.licenseStatus} />
                            ) : null}
                          </div>
                        </td>
                        <td data-label="Trạng thái">{a.archivedAt ? "Đã lưu trữ" : "Đang dùng"}</td>
                        {canWrite ? <td data-label="Thao tác">{a.archivedAt ? null : <ProviderAccountRowActions slug={a.slug} name={a.name} />}</td> : null}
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
