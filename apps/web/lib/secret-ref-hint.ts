import { looksLikeSecret } from "@aidevteam/contracts";

export const SECRET_REF_HINT = "env:AIDEV_SECRET_<TÊN> hoặc file:/run/secrets/<tên>";

export const SECRET_LIKE_CLIENT_WARNING =
  "Đây có vẻ là giá trị secret, không phải tham chiếu. Không dán secret vào đây — hãy đặt secret trên server rồi nhập tham chiếu (env:AIDEV_SECRET_… hoặc file:/run/secrets/…).";

const COMMON_KEY_PREFIX_RE =
  /^(?:sk-ant-|sk-[A-Za-z0-9]{4,}|gh[pousr]_|github_pat_|xox[abprs]-|AKIA[0-9A-Z]{4,}|ASIA[0-9A-Z]{4,}|AIza|eyJ[A-Za-z0-9_-]+\.|-----BEGIN )/;

/** Client-side check: catch pasted credentials before they leave the browser. */
export function isLikelySecretValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (COMMON_KEY_PREFIX_RE.test(trimmed)) return true;
  return looksLikeSecret(trimmed);
}

/** Returns a Vietnamese warning message if the input looks like a raw secret, or null otherwise. */
export function validateSecretRefClient(value: string): string | null {
  return isLikelySecretValue(value) ? SECRET_LIKE_CLIENT_WARNING : null;
}
