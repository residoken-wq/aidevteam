import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DescriptionSchema, NameSchema, rejectNullBytes, SlugSchema } from "./common";

describe("common contracts (null-byte & Unicode handling)", () => {
  it("rejectNullBytes rejects strings containing U+0000 and preserves valid Unicode", () => {
    const schema = rejectNullBytes(z.string().min(1).max(100));

    expect(schema.safeParse("abc\u0000def").success).toBe(false);
    expect(schema.safeParse("\u0000").success).toBe(false);
    expect(schema.safeParse("Dự án tiếng Việt có dấu 🚀✨").success).toBe(true);
  });

  it("NameSchema rejects null bytes and accepts Vietnamese diacritics and emoji", () => {
    expect(NameSchema.safeParse("proj\u0000name").success).toBe(false);
    expect(NameSchema.safeParse("\u0000").success).toBe(false);
    expect(NameSchema.parse("  Bảng điều khiển AI 🚀  ")).toBe("Bảng điều khiển AI 🚀");
  });

  it("DescriptionSchema rejects null bytes and accepts Vietnamese diacritics and emoji", () => {
    expect(DescriptionSchema.safeParse("desc\u0000text").success).toBe(false);
    expect(DescriptionSchema.parse("Mô tả có dấu tiếng Việt và emoji 🎯🔥")).toBe(
      "Mô tả có dấu tiếng Việt và emoji 🎯🔥",
    );
  });

  it("SlugSchema rejects null bytes and invalid slugs", () => {
    expect(SlugSchema.safeParse("foo\u0000bar").success).toBe(false);
    expect(SlugSchema.safeParse("valid-slug-01").success).toBe(true);
  });
});
