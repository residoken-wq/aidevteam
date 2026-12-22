import { describe, expect, it } from "vitest";
import { isValidOrgTimezone, OrgCreateSchema, OrgTimezoneSchema, OrgUpdateSchema } from "./org";
import { PERMISSIONS, PLATFORM_PERMISSIONS, ROLE_KEYS, ROLE_PERMISSIONS } from "./rbac";

describe("org contracts", () => {
  it("accepts a valid org and trims the name", () => {
    expect(OrgCreateSchema.parse({ slug: "org-test-c", name: "  Org Test C  " })).toEqual({ slug: "org-test-c", name: "Org Test C" });
  });

  it("rejects bad slugs, empty/oversized names and extra fields (no id smuggling)", () => {
    expect(OrgCreateSchema.safeParse({ slug: "Bad Slug", name: "x" }).success).toBe(false);
    expect(OrgCreateSchema.safeParse({ slug: "ok-org", name: "   " }).success).toBe(false);
    expect(OrgCreateSchema.safeParse({ slug: "ok-org", name: "x".repeat(201) }).success).toBe(false);
    expect(OrgCreateSchema.safeParse({ slug: "ok-org", name: "x", id: "u" }).success).toBe(false);
  });

  it("update only allows the name", () => {
    expect(OrgUpdateSchema.safeParse({ name: "New" }).success).toBe(true);
    expect(OrgUpdateSchema.safeParse({ slug: "renamed" }).success).toBe(false);
    expect(OrgUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("FIX-02: rejects null bytes in OrgNameSchema and accepts valid Vietnamese text", () => {
    expect(OrgCreateSchema.safeParse({ slug: "org-vn", name: "Tổ chức\u0000Thử nghiệm" }).success).toBe(false);
    expect(OrgUpdateSchema.safeParse({ name: "Phòng\u0000Kỹ thuật" }).success).toBe(false);
    expect(OrgCreateSchema.parse({ slug: "org-vn", name: "  Đội Phát triển Việt Nam  " })).toEqual({
      slug: "org-vn",
      name: "Đội Phát triển Việt Nam",
    });
    expect(OrgUpdateSchema.parse({ name: "  Trung tâm Điều hành AI  " })).toEqual({
      name: "Trung tâm Điều hành AI",
    });
  });
});

describe("platform permissions are separate from org roles", () => {
  it("no org role grants a platform permission", () => {
    for (const role of ROLE_KEYS) for (const p of PLATFORM_PERMISSIONS) expect(ROLE_PERMISSIONS[role].has(p as never)).toBe(false);
    for (const p of PLATFORM_PERMISSIONS) expect((PERMISSIONS as readonly string[]).includes(p)).toBe(false);
  });
});

describe("isValidOrgTimezone (MO-09)", () => {
  it("accepts valid IANA timezones and UTC", () => {
    expect(isValidOrgTimezone("Asia/Ho_Chi_Minh")).toBe(true);
    expect(isValidOrgTimezone("UTC")).toBe(true);
    expect(isValidOrgTimezone("America/New_York")).toBe(true);
    expect(isValidOrgTimezone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(isValidOrgTimezone("Etc/GMT+7")).toBe(true);
    expect(OrgTimezoneSchema.safeParse("Asia/Tokyo").success).toBe(true);
  });

  it("rejects empty, path traversal, oversized, and unknown timezones", () => {
    expect(isValidOrgTimezone("")).toBe(false);
    expect(isValidOrgTimezone("../etc/passwd")).toBe(false);
    expect(isValidOrgTimezone("Asia/..")).toBe(false);
    expect(isValidOrgTimezone("A".repeat(65))).toBe(false);
    expect(isValidOrgTimezone("Asia/NotARealCity")).toBe(false);
    expect(isValidOrgTimezone("Invalid")).toBe(false);
    expect(isValidOrgTimezone("Asia / Ho_Chi_Minh")).toBe(false);
    expect(OrgTimezoneSchema.safeParse("../").success).toBe(false);
  });
});
