import type { ReactNode } from "react";
import { headers } from "next/headers";
import { navSections } from "../lib/nav";
import { currentUser, type Me } from "../lib/server-api";
import { ShellClient } from "./shell-client";

/**
 * Header + sidebar around every page for a signed-in user. Not signed in → page only (each page still guards
 * itself: apiGet 401 → /login). /login is excluded in ShellClient via usePathname, and /embed* is excluded
 * server-side via proxy-injected x-embed-route so operator identity is never serialized into iframe responses.
 */
export async function AppShell({ children }: { children: ReactNode }) {
  const reqHeaders = await headers();
  if (reqHeaders.get("x-embed-route") === "1") {
    return <>{children}</>;
  }

  const me: Me | null = await currentUser().catch(() => null);
  if (!me) return <>{children}</>;

  const { main, platform } = navSections(me);
  return (
    <ShellClient me={me} main={main} platform={platform}>
      {children}
    </ShellClient>
  );
}
