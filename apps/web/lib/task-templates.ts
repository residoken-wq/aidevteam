import type { TaskContract } from "@aidevteam/contracts";

export type TaskTemplateKey =
  | "custom"
  | "bugfix"
  | "small-feature"
  | "large-feature"
  | "docs"
  | "tests";

export interface TaskTemplateDefinition {
  key: TaskTemplateKey;
  label: string;
  hint: string;
  descriptionPlaceholder: string;
  acceptanceCriteria: string[];
}

export interface BuildContractInput {
  title: string;
  description: string;
  allowedPaths: string[];
}

export const TASK_TEMPLATES: readonly TaskTemplateDefinition[] = [
  {
    key: "custom",
    label: "Tuỳ chỉnh",
    hint: "Tạo task tự do, tự soạn hợp đồng sau nếu cần giao cho agent.",
    descriptionPlaceholder: "Mô tả chi tiết yêu cầu của task...",
    acceptanceCriteria: [],
  },
  {
    key: "bugfix",
    label: "Sửa lỗi",
    hint: "Dùng khi cần sửa một lỗi cụ thể mà không làm thay đổi hành vi khác.",
    descriptionPlaceholder: "Mô tả lỗi đang gặp, các bước tái hiện và kết quả mong muốn...",
    acceptanceCriteria: [
      "Lỗi mô tả không còn tái hiện",
      "Không đổi hành vi khác",
    ],
  },
  {
    key: "small-feature",
    label: "Tính năng nhỏ",
    hint: "Dùng khi thêm một tính năng nhỏ hoặc cải tiến gọn trong phạm vi rõ ràng.",
    descriptionPlaceholder: "Mô tả tính năng cần thêm, hành vi mong đợi và phạm vi ảnh hưởng...",
    acceptanceCriteria: [
      "Tính năng hoạt động như mô tả",
      "Có test cho phần mới nếu repo có test",
    ],
  },
  {
    key: "large-feature",
    label: "Tính năng lớn",
    hint: "Dùng cho tính năng nhiều phần; nên tách thành các task nhỏ hơn nếu quá lớn và nhớ sửa các câu hỏi AC thành tiêu chí cụ thể.",
    descriptionPlaceholder:
      "Mô tả tính năng, phân quyền, dữ liệu cần lưu, phạm vi ảnh hưởng và cân nhắc tách nhỏ nếu cần...",
    acceptanceCriteria: [
      "Ai được dùng tính năng? Người không có quyền nhận lỗi gì (có test âm)",
      "Dữ liệu cá nhân nào được lưu, lưu bao lâu, có cần đồng ý không",
      "Migration có rollback",
      "Lệnh test và kết quả mong đợi",
      "Hiệu năng: giới hạn thời gian/khối lượng",
    ],
  },
  {
    key: "docs",
    label: "Cập nhật tài liệu",
    hint: "Dùng khi chỉ cập nhật tài liệu, hướng dẫn hoặc ghi chú.",
    descriptionPlaceholder: "Mô tả phần tài liệu cần cập nhật và nội dung cần bổ sung...",
    acceptanceCriteria: [
      "Nội dung chính xác, dễ đọc",
      "Chỉ sửa file tài liệu được phép",
    ],
  },
  {
    key: "tests",
    label: "Viết thêm test",
    hint: "Dùng khi bổ sung unit test hoặc integration test cho mã nguồn hiện có.",
    descriptionPlaceholder: "Mô tả chức năng cần viết thêm test và các trường hợp cần kiểm tra...",
    acceptanceCriteria: [
      "Test mới chạy được và pass",
    ],
  },
] as const;

export function getTaskTemplate(key: TaskTemplateKey): TaskTemplateDefinition {
  return TASK_TEMPLATES.find((t) => t.key === key) ?? TASK_TEMPLATES[0]!;
}

/**
 * Builds a TaskContract from a preset template.
 * Returns null for "custom" (no contract is generated automatically).
 */
export function buildContractFromTemplate(
  key: TaskTemplateKey,
  input: BuildContractInput,
): TaskContract | null {
  if (key === "custom") {
    return null;
  }

  const template = getTaskTemplate(key);
  const titleTrimmed = input.title.trim();
  const descriptionTrimmed = input.description.trim();
  const combined = [titleTrimmed, descriptionTrimmed].filter(Boolean).join("\n\n");
  const objective = (combined || template.label).slice(0, 2000).trim();

  const allowedPaths = input.allowedPaths
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  return {
    version: 1,
    objective,
    acceptanceCriteria: template.acceptanceCriteria.map((text, idx) => ({
      id: `AC-${idx + 1}`,
      text,
    })),
    allowedPaths,
    forbiddenPaths: [],
    testCommands: [],
    outOfScope: [],
    notes: null,
  };
}
