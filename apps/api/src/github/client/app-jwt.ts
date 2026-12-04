import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { GithubAppJwtError } from "./errors";

export { GithubAppJwtError };

const JWT_HEADER_B64 = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString("base64url");
const CLOCK_DRIFT_BACKDATE_SEC = 60;
const JWT_TTL_SEC = 9 * 60;

export interface AppJwtOptions {
  appId: number;
  privateKey: string | KeyObject;
  nowMs?: number;
}

export function validateGithubAppId(appId: number): number {
  if (!Number.isSafeInteger(appId) || appId <= 0) {
    throw new GithubAppJwtError("invalid GitHub App ID");
  }
  return appId;
}

/** Parse and validate an RSA PEM private key without leaking key material on failure. */
export function parseGithubAppPrivateKey(privateKeyPem: string): KeyObject {
  if (typeof privateKeyPem !== "string" || privateKeyPem.trim().length === 0) {
    throw new GithubAppJwtError("invalid GitHub App private key");
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(privateKeyPem);
  } catch {
    throw new GithubAppJwtError("invalid GitHub App private key");
  }
  if (key.type !== "private" || key.asymmetricKeyType !== "rsa") {
    throw new GithubAppJwtError("invalid GitHub App private key: expected RSA private key");
  }
  return key;
}

/**
 * Sign a short-lived RS256 JWT for authenticating as a GitHub App.
 * Claims follow GitHub App JWT docs: iat = now - 60s, exp = now + 9m (<= 10m), iss = App ID.
 */
export function signAppJwt(opts: AppJwtOptions): string {
  const appId = validateGithubAppId(opts.appId);
  const key = typeof opts.privateKey === "string" ? parseGithubAppPrivateKey(opts.privateKey) : opts.privateKey;
  if (key.type !== "private" || key.asymmetricKeyType !== "rsa") {
    throw new GithubAppJwtError("invalid GitHub App private key: expected RSA private key");
  }

  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const payload = {
    iat: nowSec - CLOCK_DRIFT_BACKDATE_SEC,
    exp: nowSec + JWT_TTL_SEC,
    iss: appId,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${JWT_HEADER_B64}.${payloadB64}`;

  try {
    const signature = sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), key);
    return `${signingInput}.${signature.toString("base64url")}`;
  } catch {
    throw new GithubAppJwtError("failed to sign GitHub App JWT with private key");
  }
}

export class GithubAppJwtSigner {
  private readonly appId: number;
  private readonly key: KeyObject;

  constructor(appId: number, privateKeyPem: string) {
    this.appId = validateGithubAppId(appId);
    this.key = parseGithubAppPrivateKey(privateKeyPem);
  }

  sign(nowMs?: number): string {
    return signAppJwt({
      appId: this.appId,
      privateKey: this.key,
      nowMs,
    });
  }
}
