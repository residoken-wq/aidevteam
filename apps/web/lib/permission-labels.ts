import type { Permission } from "@aidevteam/contracts";

/** Display order of the areas in the permission preview. */
export const PERMISSION_AREAS = [
  "Tổ chức và thành viên",
  "Dự án",
  "Task và run",
  "Agent và worker",
  "Tài khoản provider",
  "Release và audit",
  "Hỗ trợ khách hàng",
  "Tài liệu phát hành",
] as const;
export type PermissionArea = (typeof PERMISSION_AREAS)[number];

export interface PermissionLabel {
  area: PermissionArea;
  label: string;
}

/**
 * Vietnamese wording only. Which role holds which permission comes from ROLE_PERMISSIONS in contracts; the Record
 * type makes a newly added permission fail typecheck until it is described here.
 */
export const PERMISSION_LABELS: Record<Permission, PermissionLabel> = {
  "dashboard:read": { area: "Tổ chức và thành viên", label: "Xem trang tổng quan" },
  "org:read": { area: "Tổ chức và thành viên", label: "Xem thông tin tổ chức" },
  "member:read": { area: "Tổ chức và thành viên", label: "Xem danh sách thành viên" },
  "member:write": { area: "Tổ chức và thành viên", label: "Gán và gỡ vai trò của thành viên" },
  "project:read": { area: "Dự án", label: "Xem dự án" },
  "project:write": { area: "Dự án", label: "Tạo và sửa dự án" },
  "project:assign": { area: "Dự án", label: "Giao dự án cho thành viên dự án" },
  "project:repo_link": { area: "Dự án", label: "Gắn và gỡ repo GitHub của dự án" },
  "task:read": { area: "Task và run", label: "Xem task" },
  "task:write": { area: "Task và run", label: "Tạo và sửa task" },
  "dispatch:execute": { area: "Task và run", label: "Giao task cho worker chạy" },
  "run:read": { area: "Task và run", label: "Xem run và log" },
  "run_tool_approval:decide": { area: "Task và run", label: "Cho phép hoặc từ chối lệnh tool của run đang chạy" },
  "agent:read": { area: "Agent và worker", label: "Xem agent" },
  "agent:write": { area: "Agent và worker", label: "Tạo và sửa agent" },
  "worker:read": { area: "Agent và worker", label: "Xem worker" },
  "worker:write": { area: "Agent và worker", label: "Tạo và sửa worker" },
  "provider_account:read": { area: "Tài khoản provider", label: "Xem tài khoản provider (không thấy giá trị khoá)" },
  "provider_account:write": { area: "Tài khoản provider", label: "Tạo và sửa tài khoản provider" },
  "provider_account:license": { area: "Tài khoản provider", label: "Đổi trạng thái giấy phép của tài khoản provider" },
  "provider_account:usage_mode": { area: "Tài khoản provider", label: "Đổi chế độ sử dụng tài khoản provider (cần passkey)" },
  "provider_secret:write": { area: "Tài khoản provider", label: "Đặt, thay và xoá API key của provider (cần passkey)" },
  "approval:read": { area: "Release và audit", label: "Xem phê duyệt và lịch release" },
  "audit:read": { area: "Release và audit", label: "Xem nhật ký audit" },
  "support_product:read": { area: "Hỗ trợ khách hàng", label: "Xem cấu hình sản phẩm hỗ trợ" },
  "support_product:write": { area: "Hỗ trợ khách hàng", label: "Sửa cấu hình sản phẩm hỗ trợ" },
  "support_ticket:read": { area: "Hỗ trợ khách hàng", label: "Xem ticket của khách hàng" },
  "support_kb_proposal:read": { area: "Hỗ trợ khách hàng", label: "Xem đề xuất sửa tài liệu hỗ trợ" },
  "support_kb_proposal:create": { area: "Hỗ trợ khách hàng", label: "Tạo đề xuất sửa tài liệu hỗ trợ" },
  "support_kb_proposal:review": { area: "Hỗ trợ khách hàng", label: "Duyệt hoặc từ chối đề xuất sửa tài liệu hỗ trợ" },
  "docs_draft:read": { area: "Tài liệu phát hành", label: "Xem bản nháp tài liệu" },
  "docs_draft:generate": { area: "Tài liệu phát hành", label: "Sinh bản nháp tài liệu" },
  "docs_draft:review": { area: "Tài liệu phát hành", label: "Duyệt bản nháp tài liệu" },
  "docs_draft:publish": { area: "Tài liệu phát hành", label: "Xuất bản tài liệu" },
};
