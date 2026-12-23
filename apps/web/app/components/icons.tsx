import type { SVGProps } from "react";

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

function SvgBase({ size = 18, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function IconHome(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M3 10.5L12 3l9 7.5" />
      <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" />
    </SvgBase>
  );
}

export function IconFolder(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z" />
    </SvgBase>
  );
}

export function IconCheckSquare(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M8 12l3 3 5-6" />
    </SvgBase>
  );
}

export function IconBot(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="4" y="7" width="16" height="13" rx="3" />
      <path d="M12 3v4" />
      <circle cx="9" cy="13" r="1" fill="currentColor" />
      <circle cx="15" cy="13" r="1" fill="currentColor" />
      <path d="M9 17h6" />
    </SvgBase>
  );
}

export function IconKey(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9" />
      <path d="M17 6l2 2" />
      <path d="M19 4l2 2" />
    </SvgBase>
  );
}

export function IconServer(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <circle cx="7" cy="7.5" r="0.8" fill="currentColor" />
      <circle cx="7" cy="16.5" r="0.8" fill="currentColor" />
    </SvgBase>
  );
}

export function IconPlay(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="12" cy="12" r="9" />
      <polygon points="10,8 16,12 10,16" fill="currentColor" stroke="none" />
    </SvgBase>
  );
}

export function IconShieldCheck(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
      <path d="M9 12l2 2 4-4" />
    </SvgBase>
  );
}

export function IconLifeBuoy(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4" />
      <path d="M5.6 5.6l3.5 3.5" />
      <path d="M14.9 14.9l3.5 3.5" />
      <path d="M18.4 5.6l-3.5 3.5" />
      <path d="M9.1 14.9l-3.5 3.5" />
    </SvgBase>
  );
}

export function IconUsers(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 19c0-3 2.7-5 6-5s6 2 6 5" />
      <circle cx="17" cy="9" r="2.2" />
      <path d="M16.5 14.5c2.5.4 4.5 2 4.5 4.5" />
    </SvgBase>
  );
}

export function IconBuilding(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 7h2M14 7h2M8 11h2M14 11h2M10 21v-4h4v4" />
    </SvgBase>
  );
}

export function IconMenu(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </SvgBase>
  );
}

export function IconX(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M6 6l12 12M18 6l-12 12" />
    </SvgBase>
  );
}

export function IconPanelLeft(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </SvgBase>
  );
}

export function IconInbox(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 13l2.5-7h11L20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-6z" />
      <path d="M4 13h5l1.5 2h3L15 13h5" />
    </SvgBase>
  );
}

export function IconUser(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-3.8 3.6-6 8-6s8 2.2 8 6" />
    </SvgBase>
  );
}

export function IconFilter(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M3 5h18l-7 8v5l-4 2v-7L3 5z" />
    </SvgBase>
  );
}

export function IconWallet(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 10h18" />
      <circle cx="16.5" cy="14.5" r="1" fill="currentColor" />
    </SvgBase>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M6 9l6 6 6-6" />
    </SvgBase>
  );
}

export function NavIcon({ href, size = 18, className }: { href: string; size?: number; className?: string }) {
  switch (href) {
    case "/dashboard":
      return <IconHome size={size} className={className} />;
    case "/projects":
      return <IconFolder size={size} className={className} />;
    case "/tasks":
      return <IconCheckSquare size={size} className={className} />;
    case "/agents":
      return <IconBot size={size} className={className} />;
    case "/provider-accounts":
      return <IconKey size={size} className={className} />;
    case "/workers":
      return <IconServer size={size} className={className} />;
    case "/runs":
      return <IconPlay size={size} className={className} />;
    case "/approvals":
      return <IconShieldCheck size={size} className={className} />;
    case "/budgets":
      return <IconWallet size={size} className={className} />;
    case "/support":
      return <IconLifeBuoy size={size} className={className} />;
    case "/members":
      return <IconUsers size={size} className={className} />;
    case "/platform/orgs":
      return <IconBuilding size={size} className={className} />;
    default:
      return <IconFolder size={size} className={className} />;
  }
}
