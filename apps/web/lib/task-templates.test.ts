import { TaskContractSchema } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import {
  buildContractFromTemplate,
  getTaskTemplate,
  TASK_TEMPLATES,
  type TaskTemplateKey,
} from "./task-templates";

describe("task-templates (UXR-4)", () => {
  it("defines all 6 expected templates with Vietnamese labels and 1-sentence hints", () => {
    expect(TASK_TEMPLATES.map((t) => t.key)).toEqual([
      "custom",
      "bugfix",
      "small-feature",
      "large-feature",
      "docs",
      "tests",
    ]);
    for (const t of TASK_TEMPLATES) {
      expect(t.label.length).toBeGreaterThan(0);
      expect(t.hint.length).toBeGreaterThan(0);
      expect(t.descriptionPlaceholder.length).toBeGreaterThan(0);
    }
    expect(getTaskTemplate("bugfix").label).toBe("Sửa lỗi");
    expect(getTaskTemplate("small-feature").label).toBe("Tính năng nhỏ");
    expect(getTaskTemplate("large-feature").label).toBe("Tính năng lớn");
    expect(getTaskTemplate("large-feature").hint).toContain("tách");
    expect(getTaskTemplate("docs").label).toBe("Cập nhật tài liệu");
    expect(getTaskTemplate("tests").label).toBe("Viết thêm test");
    expect(getTaskTemplate("custom").label).toBe("Tuỳ chỉnh");
  });

  it("returns null for custom template", () => {
    const result = buildContractFromTemplate("custom", {
      title: "Custom task",
      description: "Some details",
      allowedPaths: ["apps/web/**"],
    });
    expect(result).toBeNull();
  });

  it.each<{
    key: Exclude<TaskTemplateKey, "custom">;
    expectedAc: string[];
  }>([
    {
      key: "bugfix",
      expectedAc: ["Lỗi mô tả không còn tái hiện", "Không đổi hành vi khác"],
    },
    {
      key: "small-feature",
      expectedAc: [
        "Tính năng hoạt động như mô tả",
        "Có test cho phần mới nếu repo có test",
      ],
    },
    {
      key: "large-feature",
      expectedAc: [
        "Ai được dùng tính năng? Người không có quyền nhận lỗi gì (có test âm)",
        "Dữ liệu cá nhân nào được lưu, lưu bao lâu, có cần đồng ý không",
        "Migration có rollback",
        "Lệnh test và kết quả mong đợi",
        "Hiệu năng: giới hạn thời gian/khối lượng",
      ],
    },
    {
      key: "docs",
      expectedAc: [
        "Nội dung chính xác, dễ đọc",
        "Chỉ sửa file tài liệu được phép",
      ],
    },
    {
      key: "tests",
      expectedAc: ["Test mới chạy được và pass"],
    },
  ])(
    "builds a valid TaskContract passing TaskContractSchema for template '$key'",
    ({ key, expectedAc }) => {
      const contract = buildContractFromTemplate(key, {
        title: "Task title 01",
        description: "Task description 01",
        allowedPaths: ["apps/web/app/page.tsx", "  apps/web/lib/**  ", ""],
      });

      expect(contract).not.toBeNull();
      const parsed = TaskContractSchema.safeParse(contract);
      expect(parsed.success).toBe(true);

      if (contract) {
        expect(contract.version).toBe(1);
        expect(contract.objective).toBe("Task title 01\n\nTask description 01");
        expect(contract.acceptanceCriteria).toEqual(
          expectedAc.map((text, idx) => ({ id: `AC-${idx + 1}`, text })),
        );
        expect(contract.allowedPaths).toEqual([
          "apps/web/app/page.tsx",
          "apps/web/lib/**",
        ]);
        expect(contract.forbiddenPaths).toEqual([]);
        expect(contract.testCommands).toEqual([]);
      }
    },
  );

  it("truncates objective to at most 2000 characters and still passes TaskContractSchema", () => {
    const longDescription = "a".repeat(2500);
    const contract = buildContractFromTemplate("bugfix", {
      title: "Fix long bug",
      description: longDescription,
      allowedPaths: ["apps/web/lib/task-templates.ts"],
    });

    expect(contract).not.toBeNull();
    expect(contract!.objective.length).toBeLessThanOrEqual(2000);
    const parsed = TaskContractSchema.safeParse(contract);
    expect(parsed.success).toBe(true);
  });
});
