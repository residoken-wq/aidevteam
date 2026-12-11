"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export function isNavHrefActive(pathname: string, href: string): boolean {
  return pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));
}

export function NavLink({
  href,
  children,
  onNavigate,
  className,
  title,
  ariaLabel,
}: {
  href: string;
  children: ReactNode;
  onNavigate?: () => void;
  className?: string;
  title?: string;
  ariaLabel?: string;
}) {
  const pathname = usePathname();
  const isCurrent = isNavHrefActive(pathname, href);

  return (
    <Link
      href={href}
      className={className}
      title={title}
      aria-label={ariaLabel}
      aria-current={isCurrent ? "page" : undefined}
      onClick={onNavigate}
    >
      {children}
    </Link>
  );
}
