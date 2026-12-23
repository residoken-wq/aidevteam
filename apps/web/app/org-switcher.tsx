"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export interface OrgMembershipOption {
  slug: string;
  name: string;
  roles: string[];
}

export type SwitchOrgResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Submit an active-org switch request to POST /auth/active-org.
 * Maps 403/401/unexpected errors to clear Vietnamese messages without leaking server internals.
 */
export async function switchActiveOrg(
  orgSlug: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SwitchOrgResult> {
  try {
    const res = await fetchImpl("/auth/active-org", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgSlug }),
      credentials: "same-origin",
    });
    if (res.status === 403) {
      return {
        ok: false,
        status: 403,
        error: "Bạn không có quyền truy cập tổ chức này (không phải thành viên).",
      };
    }
    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        error: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: "Không thể chuyển tổ chức. Vui lòng thử lại.",
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Không thể kết nối tới máy chủ để chuyển tổ chức.",
    };
  }
}

export function OrgSwitcher({
  memberships,
  activeOrgSlug,
}: {
  memberships: OrgMembershipOption[];
  activeOrgSlug: string | null;
}) {
  const router = useRouter();
  const [selectedSlug, setSelectedSlug] = useState(activeOrgSlug ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedSlug(activeOrgSlug ?? "");
  }, [activeOrgSlug]);

  if (memberships.length <= 1) {
    return null;
  }

  async function handleChange(nextSlug: string) {
    if (!nextSlug || nextSlug === activeOrgSlug) {
      setSelectedSlug(nextSlug);
      return;
    }
    setPending(true);
    setError(null);
    setSelectedSlug(nextSlug);
    const result = await switchActiveOrg(nextSlug);
    setPending(false);
    if (!result.ok) {
      setSelectedSlug(activeOrgSlug ?? "");
      setError(result.error);
      return;
    }
    router.refresh();
  }

  return (
    <div className="header-org-switcher">
      <label htmlFor="header-org-select" className="sr-only">
        Chọn tổ chức
      </label>
      <select
        id="header-org-select"
        data-testid="header-org-switcher"
        aria-label="Chọn tổ chức"
        className="select-sm"
        value={selectedSlug}
        disabled={pending}
        onChange={(e) => {
          void handleChange(e.target.value);
        }}
      >
        {!activeOrgSlug ? (
          <option value="" disabled>
            — Chọn tổ chức —
          </option>
        ) : null}
        {memberships.map((m) => (
          <option key={m.slug} value={m.slug}>
            {m.name} ({m.slug})
          </option>
        ))}
      </select>
      {error ? (
        <span role="alert" data-testid="header-org-switch-error" className="alert-error text-xs">
          {error}
        </span>
      ) : null}
    </div>
  );
}
