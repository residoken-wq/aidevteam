import {
  redact,
  redactDeep,
  type AssistedBriefResponse,
  type AssistedTool,
} from "@aidevteam/contracts";

export const ASSISTED_REMINDERS: readonly string[] = [
  "O-06: Chỉ sử dụng mã nguồn repo đã được PACE duyệt.",
  "O-10: Không đăng nhập tài khoản subscription cá nhân trên server.",
  "Không đưa secret, API key, thông tin xác thực hoặc dữ liệu khách hàng vào prompt hoặc công cụ AI.",
  "Đẩy code lên nhánh ai/*, mở Pull Request và đi qua CI + human review trước khi merge.",
];

function extractAcceptanceCriteria(contract: unknown): string[] {
  if (!contract || typeof contract !== "object") return [];
  const raw = (contract as { acceptanceCriteria?: unknown }).acceptanceCriteria;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export function buildAssistedBrief(input: {
  runId: string;
  projectSlug: string;
  taskNumber: number;
  tool: AssistedTool;
  repoFullName: string | null;
  title: string;
  description: string | null;
  contract: unknown;
}): AssistedBriefResponse {
  const rawCriteria = extractAcceptanceCriteria(input.contract);
  const redactedPayload = redactDeep({
    title: input.title,
    description: input.description,
    acceptanceCriteria: rawCriteria,
  }) as {
    title: string;
    description: string | null;
    acceptanceCriteria: string[];
  };

  const branchHint = `ai/${input.projectSlug}-task-${input.taskNumber}`;
  const reminders = [...ASSISTED_REMINDERS];

  const lines: string[] = [
    `# Assisted Task Brief — ${input.projectSlug} #${input.taskNumber}`,
    `Tool: ${input.tool}`,
    `Repo: ${input.repoFullName ?? "(chưa gắn repo)"}`,
    `Branch gợi ý: ${branchHint}`,
    "",
    `## Tiêu đề`,
    redactedPayload.title,
  ];

  if (redactedPayload.description) {
    lines.push("", "## Mô tả", redactedPayload.description);
  }

  if (redactedPayload.acceptanceCriteria.length > 0) {
    lines.push("", "## Tiêu chí nghiệm thu (Acceptance Criteria)");
    for (const ac of redactedPayload.acceptanceCriteria) {
      lines.push(`- ${ac}`);
    }
  }

  lines.push("", "## Nhắc nhở bắt buộc");
  for (const r of reminders) {
    lines.push(`- ${r}`);
  }

  return {
    runId: input.runId,
    projectSlug: input.projectSlug,
    taskNumber: input.taskNumber,
    tool: input.tool,
    repoFullName: input.repoFullName,
    branchHint,
    title: redactedPayload.title,
    description: redactedPayload.description,
    acceptanceCriteria: redactedPayload.acceptanceCriteria,
    reminders,
    briefText: redact(lines.join("\n")),
  };
}
