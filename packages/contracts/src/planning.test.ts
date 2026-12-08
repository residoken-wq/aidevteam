import { describe, expect, it } from "vitest";
import {
  EpicCreateSchema,
  EpicUpdateSchema,
  MilestoneCreateSchema,
  MilestoneUpdateSchema,
  SprintCreateSchema,
  SprintTransitionSchema,
  SprintUpdateSchema,
} from "./planning";

describe("planning contracts (P3-01, AC-2, AC-3)", () => {
  it("EpicCreateSchema validates valid input and rejects malformed fields", () => {
    expect(
      EpicCreateSchema.parse({
        slug: "epic-one",
        title: "  Epic One  ",
        description: "An epic description",
        milestoneSlug: "m-one",
      }),
    ).toEqual({
      slug: "epic-one",
      title: "Epic One",
      description: "An epic description",
      milestoneSlug: "m-one",
    });

    expect(EpicCreateSchema.safeParse({ slug: "INVALID", title: "Valid" }).success).toBe(false);
    expect(EpicCreateSchema.safeParse({ slug: "valid-slug", title: "" }).success).toBe(false);
  });

  it("EpicUpdateSchema requires at least one field and allows clearing milestone/description", () => {
    expect(EpicUpdateSchema.safeParse({}).success).toBe(false);
    expect(EpicUpdateSchema.parse({ milestoneSlug: null, description: null })).toEqual({
      milestoneSlug: null,
      description: null,
    });
  });

  it("MilestoneCreateSchema and MilestoneUpdateSchema validate due dates", () => {
    expect(
      MilestoneCreateSchema.parse({
        slug: "m-1",
        title: "Milestone 1",
        dueDate: "2026-12-31",
      }),
    ).toEqual({
      slug: "m-1",
      title: "Milestone 1",
      dueDate: "2026-12-31",
    });

    expect(MilestoneCreateSchema.safeParse({ slug: "m-1", title: "M", dueDate: "invalid-date" }).success).toBe(false);
    expect(MilestoneUpdateSchema.safeParse({}).success).toBe(false);
    expect(MilestoneUpdateSchema.parse({ dueDate: null })).toEqual({ dueDate: null });
  });

  it("SprintCreateSchema enforces endDate >= startDate", () => {
    expect(
      SprintCreateSchema.parse({
        name: "Sprint 1",
        startDate: "2026-01-01",
        endDate: "2026-01-14",
      }),
    ).toEqual({
      name: "Sprint 1",
      startDate: "2026-01-01",
      endDate: "2026-01-14",
    });

    expect(
      SprintCreateSchema.safeParse({
        name: "Sprint Invalid",
        startDate: "2026-01-15",
        endDate: "2026-01-01",
      }).success,
    ).toBe(false);
  });

  it("SprintUpdateSchema validates dates and rejects empty updates", () => {
    expect(SprintUpdateSchema.safeParse({}).success).toBe(false);
    expect(
      SprintUpdateSchema.safeParse({
        startDate: "2026-02-15",
        endDate: "2026-02-01",
      }).success,
    ).toBe(false);
    expect(SprintUpdateSchema.parse({ name: "Updated Sprint" })).toEqual({ name: "Updated Sprint" });
  });

  it("SprintTransitionSchema only allows ACTIVE or CLOSED", () => {
    expect(SprintTransitionSchema.safeParse({ to: "ACTIVE" }).success).toBe(true);
    expect(SprintTransitionSchema.safeParse({ to: "CLOSED" }).success).toBe(true);
    expect(SprintTransitionSchema.safeParse({ to: "PLANNED" }).success).toBe(false);
    expect(SprintTransitionSchema.safeParse({ to: "OTHER" }).success).toBe(false);
  });

  it("FIX-02: rejects null bytes in epic/milestone/sprint text fields and accepts valid Vietnamese text", () => {
    expect(EpicCreateSchema.safeParse({ slug: "ep-1", title: "Sử thi\u0000lỗi" }).success).toBe(false);
    expect(EpicCreateSchema.safeParse({ slug: "ep-1", title: "Hợp lệ", description: "Mô tả\u0000lỗi" }).success).toBe(false);
    expect(EpicUpdateSchema.safeParse({ title: "Cập nhật\u0000" }).success).toBe(false);
    expect(EpicUpdateSchema.safeParse({ description: "Nội dung\u0000" }).success).toBe(false);
    expect(MilestoneCreateSchema.safeParse({ slug: "ms-1", title: "Cột mốc\u0000" }).success).toBe(false);
    expect(MilestoneUpdateSchema.safeParse({ title: "Cột mốc\u0000mới" }).success).toBe(false);
    expect(SprintCreateSchema.safeParse({ name: "Chu kỳ\u00001", startDate: "2026-01-01", endDate: "2026-01-14" }).success).toBe(false);
    expect(SprintUpdateSchema.safeParse({ name: "Chu kỳ\u00002" }).success).toBe(false);

    expect(
      EpicCreateSchema.parse({
        slug: "ep-vn",
        title: "  Nâng cấp Bảo mật Hệ thống  ",
        description: "Mô tả chi tiết tiếng Việt có dấu 🎯",
      }),
    ).toEqual({
      slug: "ep-vn",
      title: "Nâng cấp Bảo mật Hệ thống",
      description: "Mô tả chi tiết tiếng Việt có dấu 🎯",
    });
    expect(EpicUpdateSchema.parse({ description: "Cập nhật mô tả tiếng Việt" })).toEqual({
      description: "Cập nhật mô tả tiếng Việt",
    });
    expect(MilestoneCreateSchema.parse({ slug: "ms-vn", title: "  Phát hành Bản 0.1  " }).title).toBe(
      "Phát hành Bản 0.1",
    );
    expect(
      SprintCreateSchema.parse({
        name: "  Giai đoạn Kiểm thử 01  ",
        startDate: "2026-01-01",
        endDate: "2026-01-14",
      }).name,
    ).toBe("Giai đoạn Kiểm thử 01");
  });
});
