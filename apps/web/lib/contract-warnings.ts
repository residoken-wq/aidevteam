import type { TaskContract } from "@aidevteam/contracts";
import { TASK_TEMPLATES } from "./task-templates";

export type ContractWarningCode =
  | "empty_allowed_paths"
  | "few_acceptance_criteria"
  | "template_placeholder_ac"
  | "empty_test_commands"
  | "personal_data_missing_ac";

export interface ContractWarning {
  code: ContractWarningCode;
  message: string;
}

const TEMPLATE_AC_TEXTS: ReadonlySet<string> = new Set(
  TASK_TEMPLATES.flatMap((t) => t.acceptanceCriteria.map((text) => text.trim())),
);

const PERSONAL_DATA_OBJECTIVE_RE =
  /(?<!\p{L})(?:ip|geoip|vị trí|email|số điện thoại|cccd|visitor|tracking)(?!\p{L})/iu;

const PERSONAL_DATA_AC_RE =
  /(?:dữ liệu cá nhân|lưu bao lâu|(?<!\p{L})ip(?!\p{L}))/iu;

export type ContractWarningInput = Pick<
  TaskContract,
  "objective" | "acceptanceCriteria" | "allowedPaths" | "testCommands"
>;

/**
 * Evaluates a TaskContract (or draft form contract) and returns non-blocking
 * quality warnings for weak or incomplete specifications.
 */
export function getContractWarnings(contract: ContractWarningInput): ContractWarning[] {
  const warnings: ContractWarning[] = [];

  if (contract.allowedPaths.length === 0) {
    warnings.push({
      code: "empty_allowed_paths",
      message: "Chưa giới hạn file: agent được sửa mọi file ngoài danh sách cấm.",
    });
  }

  const nonEmptyAcs = contract.acceptanceCriteria
    .map((ac) => ac.text.trim())
    .filter((text) => text.length > 0);

  if (nonEmptyAcs.length < 3) {
    warnings.push({
      code: "few_acceptance_criteria",
      message:
        "Ít hơn 3 tiêu chí nghiệm thu: nên bổ sung tiêu chí cụ thể (trường hợp biên, lỗi, test) để agent và người review kiểm tra đầy đủ.",
    });
  }

  if (nonEmptyAcs.some((text) => TEMPLATE_AC_TEXTS.has(text))) {
    warnings.push({
      code: "template_placeholder_ac",
      message:
        "Có tiêu chí nghiệm thu trùng nguyên văn câu mẫu chung — hãy thay bằng tiêu chí cụ thể cho task này.",
    });
  }

  if (contract.testCommands.length === 0) {
    warnings.push({
      code: "empty_test_commands",
      message:
        "Chưa có lệnh test: nên thêm lệnh kiểm tra (vd pnpm test) để agent tự chạy xác minh.",
    });
  }

  if (
    PERSONAL_DATA_OBJECTIVE_RE.test(contract.objective) &&
    !nonEmptyAcs.some((text) => PERSONAL_DATA_AC_RE.test(text))
  ) {
    warnings.push({
      code: "personal_data_missing_ac",
      message:
        "Tính năng có thể thu thập dữ liệu cá nhân: thêm tiêu chí về lưu trữ, thời hạn, quyền truy cập.",
    });
  }

  return warnings;
}
