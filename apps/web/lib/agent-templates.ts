export type AgentTemplateKey = "custom" | "dev" | "reviewer" | "docs";

export interface AgentTemplate {
  key: AgentTemplateKey;
  label: string;
  slug: string;
  name: string;
  title: string;
  capabilities: string;
  description: string;
}

export const AGENT_TEMPLATES: readonly AgentTemplate[] = [
  {
    key: "custom",
    label: "Tuỳ chỉnh",
    slug: "",
    name: "",
    title: "",
    capabilities: "",
    description: "",
  },
  {
    key: "dev",
    label: "Dev",
    slug: "dev-agent",
    name: "Dev Agent",
    title: "Lập trình viên",
    capabilities: "backend, frontend, testing",
    description: "Phát triển tính năng mới, sửa lỗi và viết kiểm thử tự động theo yêu cầu.",
  },
  {
    key: "reviewer",
    label: "Reviewer",
    slug: "reviewer-agent",
    name: "Reviewer Agent",
    title: "Kiểm duyệt mã nguồn",
    capabilities: "code-review, security, testing",
    description: "Đánh giá chất lượng mã nguồn, phát hiện rủi ro bảo mật và kiểm tra độ phủ test trên PR.",
  },
  {
    key: "docs",
    label: "Viết tài liệu",
    slug: "docs-agent",
    name: "Docs Agent",
    title: "Biên tập tài liệu kỹ thuật",
    capabilities: "documentation, guides, changelog",
    description: "Soạn thảo và cập nhật tài liệu kỹ thuật, hướng dẫn sử dụng và ghi chú phát hành.",
  },
];

export function getAgentTemplate(key: string): AgentTemplate {
  return AGENT_TEMPLATES.find((t) => t.key === key) ?? AGENT_TEMPLATES[0]!;
}
