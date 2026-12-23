import { z } from "zod";
import { ListQuerySchema, rejectNullBytes, SlugSchema } from "./common";

export const ORG_TIMEZONE_DEFAULT = "Asia/Ho_Chi_Minh" as const;

const ORG_TIMEZONE_RE = /^(?:[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}|UTC)$/;

/**
 * Validate an IANA timezone name using length + structural regex + Intl.DateTimeFormat.
 * Rejects empty strings, path traversal, >64 chars, and unknown timezones.
 */
export function isValidOrgTimezone(tz: string): boolean {
  if (typeof tz !== "string" || tz.length < 1 || tz.length > 64) {
    return false;
  }
  if (!ORG_TIMEZONE_RE.test(tz)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const OrgTimezoneSchema = z
  .string()
  .refine(isValidOrgTimezone, { message: "timezone must be a valid IANA timezone (1-64 chars)" });

/** Org names: 1-200 characters after trimming (matches the orgs.name CHECK in migration 0001). */
export const OrgNameSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1, "name is required").max(200, "name: at most 200 characters")),
);

export const OrgCreateSchema = z.object({ slug: SlugSchema, name: OrgNameSchema }).strict();
export type OrgCreate = z.infer<typeof OrgCreateSchema>;

/** Only the name can change; the slug is an identifier used in URLs, CLI and audit. */
export const OrgUpdateSchema = z.object({ name: OrgNameSchema }).strict();
export type OrgUpdate = z.infer<typeof OrgUpdateSchema>;

export const OrgSchema = z.object({
  slug: z.string(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
});
export type Org = z.infer<typeof OrgSchema>;

export const OrgListQuerySchema = ListQuerySchema;
