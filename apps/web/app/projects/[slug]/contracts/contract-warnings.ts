import type { ProjectContractSummary } from "@aidevteam/contracts";

export const GENERIC_AC_TEMPLATES: readonly string[] = [
  "Tính năng hoạt động như mô tả",
  "Có test cho phần mới nếu repo có test",
  "Lỗi mô tả không còn tái hiện",
  "Không đổi hành vi khác",
];

export type ContractWarningInput = Pick<
  ProjectContractSummary,
  "contractState" | "allowedPaths" | "acceptanceCriteria" | "testCommands"
>;

/**
 * Non-blocking quality warnings for a task contract shown in the project Contracts tab.
 */
export function getContractWarnings(item: ContractWarningInput): string[] {
  if (item.contractState === "missing") return [];

  const warnings: string[] = [];
  if (item.allowedPaths.length === 0) {
    warnings.push("Chưa khai báo file được phép sửa (allowedPaths).");
  }
  if (item.acceptanceCriteria.length < 3) {
    warnings.push(`Ít hơn 3 tiêu chí nghiệm thu (${item.acceptanceCriteria.length}/3).`);
  }
  if (item.acceptanceCriteria.some((ac) => GENERIC_AC_TEMPLATES.includes(ac.text.trim()))) {
    warnings.push("Có tiêu chí nghiệm thu trùng nguyên văn mẫu chung.");
  }
  if (item.testCommands.length === 0) {
    warnings.push("Chưa khai báo lệnh test (testCommands).");
  }
  return warnings;
}
