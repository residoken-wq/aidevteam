import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  compareSemver,
  isDocApplicable,
  KB_BODY_MAX_BYTES,
  KB_QUERY_MAX_CHARS,
  KB_SEARCH_DEFAULT_LIMIT,
  KB_SEARCH_MAX_LIMIT,
  KB_TITLE_MAX_CHARS,
  SupportKbDocumentCreateSchema,
  SupportKbSearchQuerySchema,
} from "./support-kb";

describe("support-kb contracts (P8-03A)", () => {
  describe("SupportKbDocumentCreateSchema", () => {
    it("accepts a valid draft document with optional semver bounds", () => {
      const parsed = SupportKbDocumentCreateSchema.parse({
        doc_key: "faq.login-v1",
        title: "  Tài liệu Test 01  ",
        body_markdown: "Hướng dẫn đăng nhập tài khoản thử nghiệm.",
        min_release_version: "1.0.0-alpha.1",
        max_release_version: "2.0.0",
      });
      expect(parsed.title).toBe("Tài liệu Test 01");
      expect(parsed.min_release_version).toBe("1.0.0-alpha.1");
      expect(parsed.max_release_version).toBe("2.0.0");
    });

    it("enforces title <= 200 chars, body <= 64 KiB, and strict object keys", () => {
      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "doc-1",
          title: "a".repeat(KB_TITLE_MAX_CHARS + 1),
          body_markdown: "Valid body",
        }).success,
      ).toBe(false);

      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "doc-1",
          title: "Valid title",
          body_markdown: "a".repeat(KB_BODY_MAX_BYTES + 1),
        }).success,
      ).toBe(false);

      // Multi-byte UTF-8 exceeding 64 KiB even though char count < 65536
      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "doc-1",
          title: "Valid title",
          body_markdown: "é".repeat(KB_BODY_MAX_BYTES / 2 + 1),
        }).success,
      ).toBe(false);

      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "doc-1",
          title: "Valid title",
          body_markdown: "Valid body",
          org_id: "00000000-0000-0000-0000-000000000000",
        }).success,
      ).toBe(false);
    });

    it("rejects min_release_version > max_release_version including pre-release ordering", () => {
      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "doc-1",
          title: "Valid title",
          body_markdown: "Valid body",
          min_release_version: "1.5.0",
          max_release_version: "1.5.0-rc.1",
        }).success,
      ).toBe(false);

      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "doc-1",
          title: "Valid title",
          body_markdown: "Valid body",
          min_release_version: "1.5.0-rc.1",
          max_release_version: "1.5.0",
        }).success,
      ).toBe(true);
    });
  });

  describe("SupportKbSearchQuerySchema", () => {
    it("defaults limit to 5, caps limit at 10, and caps query at 500 chars", () => {
      const defaults = SupportKbSearchQuerySchema.parse({});
      expect(defaults.q).toBe("");
      expect(defaults.limit).toBe(KB_SEARCH_DEFAULT_LIMIT);

      expect(SupportKbSearchQuerySchema.safeParse({ q: "a".repeat(KB_QUERY_MAX_CHARS) }).success).toBe(true);
      expect(SupportKbSearchQuerySchema.safeParse({ q: "a".repeat(KB_QUERY_MAX_CHARS + 1) }).success).toBe(false);

      expect(SupportKbSearchQuerySchema.safeParse({ limit: KB_SEARCH_MAX_LIMIT }).success).toBe(true);
      expect(SupportKbSearchQuerySchema.safeParse({ limit: KB_SEARCH_MAX_LIMIT + 1 }).success).toBe(false);
      expect(SupportKbSearchQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    });
  });

  describe("compareSemver (table with pre-release)", () => {
    const orderedVersions = [
      "1.0.0-1",
      "1.0.0-2",
      "1.0.0-10",
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
      "1.0.1",
      "1.4.0",
      "1.10.0",
      "2.0.0-rc.1",
      "2.0.0",
    ];

    it.each(
      orderedVersions.slice(0, -1).map((lower, i) => ({
        lower,
        higher: orderedVersions[i + 1]!,
      })),
    )("orders $lower < $higher", ({ lower, higher }) => {
      expect(compareSemver(lower, higher)).toBeLessThan(0);
      expect(compareSemver(higher, lower)).toBeGreaterThan(0);
      expect(compareSemver(lower, lower)).toBe(0);
    });
  });

  describe("isDocApplicable", () => {
    const unversioned = { min_release_version: null, max_release_version: null };
    const minOnly = { min_release_version: "1.2.0", max_release_version: null };
    const maxOnly = { min_release_version: null, max_release_version: "1.5.0" };
    const bounded = { min_release_version: "1.2.0", max_release_version: "1.5.0" };

    it("when verified=false or release_version=null, allows ONLY unversioned docs", () => {
      expect(isDocApplicable(unversioned, { release_version: "1.3.0", verified: false })).toBe(true);
      expect(isDocApplicable(minOnly, { release_version: "1.3.0", verified: false })).toBe(false);
      expect(isDocApplicable(maxOnly, { release_version: "1.3.0", verified: false })).toBe(false);
      expect(isDocApplicable(bounded, { release_version: "1.3.0", verified: false })).toBe(false);

      expect(isDocApplicable(unversioned, { release_version: null, verified: true })).toBe(true);
      expect(isDocApplicable(bounded, { release_version: null, verified: true })).toBe(false);
      expect(isDocApplicable(unversioned, { release_version: null, verified: false })).toBe(true);
    });

    it("when verified=true, enforces inclusive semver range including boundaries and pre-release", () => {
      expect(isDocApplicable(bounded, { release_version: "1.1.9", verified: true })).toBe(false);
      expect(isDocApplicable(bounded, { release_version: "1.2.0-rc.1", verified: true })).toBe(false);
      expect(isDocApplicable(bounded, { release_version: "1.2.0", verified: true })).toBe(true);
      expect(isDocApplicable(bounded, { release_version: "1.3.5", verified: true })).toBe(true);
      expect(isDocApplicable(bounded, { release_version: "1.5.0-rc.1", verified: true })).toBe(true);
      expect(isDocApplicable(bounded, { release_version: "1.5.0", verified: true })).toBe(true);
      expect(isDocApplicable(bounded, { release_version: "1.5.1", verified: true })).toBe(false);

      expect(isDocApplicable(minOnly, { release_version: "1.2.0", verified: true })).toBe(true);
      expect(isDocApplicable(minOnly, { release_version: "9.0.0", verified: true })).toBe(true);
      expect(isDocApplicable(maxOnly, { release_version: "0.1.0", verified: true })).toBe(true);
      expect(isDocApplicable(maxOnly, { release_version: "1.5.0", verified: true })).toBe(true);
      expect(isDocApplicable(maxOnly, { release_version: "1.5.1", verified: true })).toBe(false);
    });
  });

  describe("bundle safety", () => {
    it("exports support-kb helpers through barrel without node:* imports", () => {
      expect("isDocApplicable" in barrel).toBe(true);
      expect("SupportKbDocumentCreateSchema" in barrel).toBe(true);
      const src = readFileSync(path.join(__dirname, "support-kb.ts"), "utf8");
      expect(src).not.toMatch(/["']node:/);
    });
  });

  describe("FIX-02: null byte rejection", () => {
    it("rejects null bytes in KB document and search query while accepting valid Vietnamese text", () => {
      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "faq-1",
          title: "Tiêu đề\u0000lỗi",
          body_markdown: "Nội dung hợp lệ",
        }).success,
      ).toBe(false);
      expect(
        SupportKbDocumentCreateSchema.safeParse({
          doc_key: "faq-1",
          title: "Tiêu đề hợp lệ",
          body_markdown: "Nội dung\u0000markdown",
        }).success,
      ).toBe(false);
      expect(
        SupportKbDocumentCreateSchema.parse({
          doc_key: "faq-vn",
          title: "  Hướng dẫn Cấu hình Bảo mật  ",
          body_markdown: "# Hướng dẫn\nNội dung tiếng Việt có dấu đầy đủ.",
        }).title,
      ).toBe("Hướng dẫn Cấu hình Bảo mật");

      expect(SupportKbSearchQuerySchema.safeParse({ q: "tìm\u0000kiếm" }).success).toBe(false);
      expect(SupportKbSearchQuerySchema.safeParse({ release_version: "1.0.0\u0000" }).success).toBe(false);
      expect(
        SupportKbSearchQuerySchema.parse({
          q: "Hướng dẫn đăng nhập tiếng Việt",
          release_version: "1.2.0-thử-nghiệm",
        }),
      ).toMatchObject({
        q: "Hướng dẫn đăng nhập tiếng Việt",
        release_version: "1.2.0-thử-nghiệm",
      });
    });
  });
});
