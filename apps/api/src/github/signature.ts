import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE_RE = /^sha256=[0-9a-f]{64}$/;

/**
 * Verify GitHub `X-Hub-Signature-256` against the exact raw request body bytes.
 * Returns false (never throws) for missing, empty, or malformed headers.
 */
export function verifyGithubSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!secret || typeof signatureHeader !== "string" || !SIGNATURE_RE.test(signatureHeader)) {
    return false;
  }
  const expectedHex = createHmac("sha256", secret).update(rawBody).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(signatureHeader.slice("sha256=".length), "hex");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}
