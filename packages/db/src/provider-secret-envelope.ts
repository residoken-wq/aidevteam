import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Envelope encryption and KEK file loader for `provider_secrets` (SEC-1, ADR-015 §2.1).
 *
 * Cryptography (`node:crypto` only):
 * - DEK: 32 random bytes per key.
 * - Payload encryption: AES-256-GCM, 12-byte random nonce, 16-byte auth tag.
 *   AAD = `${orgId}|${providerAccountId}|${kekVersion}` (UTF-8).
 * - DEK wrapping: AES-256-GCM with its own 12-byte random nonce and 16-byte auth tag,
 *   using the same AAD, encoded in `wrapped_dek` as:
 *   [1-byte format version = 0x01][12-byte wrap nonce][16-byte wrap auth tag][32-byte wrapped DEK].
 * - DEK buffers are zeroed (`fill(0)`) immediately after use.
 *
 * KEK file format:
 * - Files in `PROVIDER_SECRET_KEK_DIR` named `aidev-kek-v<N>` (`N` positive integer, no leading zeros).
 * - File content format: exactly 64 hex characters (representing 32 bytes / 256 bits),
 *   with optional trailing CR/LF line endings.
 * - Validation: must be a regular file, not a symlink, and on POSIX (`platform !== "win32"`)
 *   must have zero group/other permissions (`(mode & 0o077) === 0`, e.g. `chmod 0400`).
 *   Any invalid file is rejected (not loaded; fail closed).
 */

export const AES_256_GCM_ALGO = "aes-256-gcm";
export const KEK_BYTES = 32;
export const DEK_BYTES = 32;
export const NONCE_BYTES = 12;
export const AUTH_TAG_BYTES = 16;
export const WRAPPED_DEK_FORMAT_VERSION = 1;
export const WRAPPED_DEK_TOTAL_BYTES = 1 + NONCE_BYTES + AUTH_TAG_BYTES + DEK_BYTES;
export const KEK_FILE_NAME_RE = /^aidev-kek-v([1-9]\d*)$/;
const KEK_HEX_RE = /^[0-9a-fA-F]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProviderSecretCryptoErrorCode =
  | "invalid_kek"
  | "kek_not_found"
  | "invalid_wrapped_dek"
  | "secret_decrypt_failed"
  | "invalid_aad_input";

export class ProviderSecretCryptoError extends Error {
  constructor(
    public readonly code: ProviderSecretCryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProviderSecretCryptoError";
  }
}

export function buildProviderSecretAad(
  orgId: string,
  providerAccountId: string,
  kekVersion: number,
): Buffer {
  if (!UUID_RE.test(orgId) || !UUID_RE.test(providerAccountId)) {
    throw new ProviderSecretCryptoError("invalid_aad_input", "invalid orgId or providerAccountId for AAD");
  }
  if (!Number.isInteger(kekVersion) || kekVersion <= 0) {
    throw new ProviderSecretCryptoError("invalid_aad_input", "invalid kekVersion for AAD");
  }
  return Buffer.from(`${orgId.toLowerCase()}|${providerAccountId.toLowerCase()}|${kekVersion}`, "utf8");
}

function assertValidKek(kek: Buffer): void {
  if (!Buffer.isBuffer(kek) || kek.length !== KEK_BYTES) {
    throw new ProviderSecretCryptoError("invalid_kek", "KEK must be a 32-byte Buffer");
  }
}

export interface EncryptProviderSecretInput {
  readonly plaintext: string;
  readonly orgId: string;
  readonly providerAccountId: string;
  readonly kekVersion: number;
  readonly kek: Buffer;
}

export interface EncryptedProviderSecret {
  readonly ciphertext: Buffer;
  readonly nonce: Buffer;
  readonly authTag: Buffer;
  readonly wrappedDek: Buffer;
  readonly kekVersion: number;
}

function encryptPayloadWithDek(
  plaintextBuf: Buffer,
  dek: Buffer,
  aad: Buffer,
): { ciphertext: Buffer; nonce: Buffer; authTag: Buffer } {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(AES_256_GCM_ALGO, dek, nonce, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { ciphertext, nonce, authTag };
}

function wrapDekWithKek(dek: Buffer, kek: Buffer, aad: Buffer): Buffer {
  const wrapNonce = randomBytes(NONCE_BYTES);
  const wrapCipher = createCipheriv(AES_256_GCM_ALGO, kek, wrapNonce, { authTagLength: AUTH_TAG_BYTES });
  wrapCipher.setAAD(aad);
  const wrappedCiphertext = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
  const wrapTag = wrapCipher.getAuthTag();
  return Buffer.concat([
    Buffer.from([WRAPPED_DEK_FORMAT_VERSION]),
    wrapNonce,
    wrapTag,
    wrappedCiphertext,
  ]);
}

function unwrapDekWithKek(input: DecryptProviderSecretInput, kek: Buffer, aad: Buffer): Buffer {
  if (!Buffer.isBuffer(input.nonce) || input.nonce.length !== NONCE_BYTES) {
    throw new ProviderSecretCryptoError("secret_decrypt_failed", "invalid nonce length");
  }
  if (!Buffer.isBuffer(input.authTag) || input.authTag.length !== AUTH_TAG_BYTES) {
    throw new ProviderSecretCryptoError("secret_decrypt_failed", "invalid auth_tag length");
  }
  if (!Buffer.isBuffer(input.ciphertext) || input.ciphertext.length === 0) {
    throw new ProviderSecretCryptoError("secret_decrypt_failed", "invalid ciphertext");
  }
  if (
    !Buffer.isBuffer(input.wrappedDek) ||
    input.wrappedDek.length !== WRAPPED_DEK_TOTAL_BYTES ||
    input.wrappedDek[0] !== WRAPPED_DEK_FORMAT_VERSION
  ) {
    throw new ProviderSecretCryptoError("invalid_wrapped_dek", "invalid wrapped_dek format");
  }

  const wrapNonce = input.wrappedDek.subarray(1, 1 + NONCE_BYTES);
  const wrapTag = input.wrappedDek.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + AUTH_TAG_BYTES);
  const wrappedCiphertext = input.wrappedDek.subarray(1 + NONCE_BYTES + AUTH_TAG_BYTES);

  let dek: Buffer;
  try {
    const unwrapDecipher = createDecipheriv(AES_256_GCM_ALGO, kek, wrapNonce, { authTagLength: AUTH_TAG_BYTES });
    unwrapDecipher.setAAD(aad);
    unwrapDecipher.setAuthTag(wrapTag);
    dek = Buffer.concat([unwrapDecipher.update(wrappedCiphertext), unwrapDecipher.final()]);
  } catch {
    throw new ProviderSecretCryptoError("secret_decrypt_failed", "failed to unwrap provider secret DEK");
  }

  if (dek.length !== DEK_BYTES) {
    dek.fill(0);
    throw new ProviderSecretCryptoError("invalid_wrapped_dek", "unwrapped DEK has invalid length");
  }
  return dek;
}

function decryptPayloadWithDek(input: DecryptProviderSecretInput, dek: Buffer, aad: Buffer): Buffer {
  try {
    const decipher = createDecipheriv(AES_256_GCM_ALGO, dek, input.nonce, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(input.authTag);
    return Buffer.concat([decipher.update(input.ciphertext), decipher.final()]);
  } catch {
    throw new ProviderSecretCryptoError("secret_decrypt_failed", "failed to decrypt provider secret");
  }
}

export function encryptProviderSecret(input: EncryptProviderSecretInput): EncryptedProviderSecret {
  assertValidKek(input.kek);
  if (typeof input.plaintext !== "string" || input.plaintext.length === 0) {
    throw new ProviderSecretCryptoError("invalid_aad_input", "plaintext must be a non-empty string");
  }
  const aad = buildProviderSecretAad(input.orgId, input.providerAccountId, input.kekVersion);
  const dek = randomBytes(DEK_BYTES);
  const plaintextBuf = Buffer.from(input.plaintext, "utf8");
  try {
    const { ciphertext, nonce, authTag } = encryptPayloadWithDek(plaintextBuf, dek, aad);
    const wrappedDek = wrapDekWithKek(dek, input.kek, aad);

    return {
      ciphertext,
      nonce,
      authTag,
      wrappedDek,
      kekVersion: input.kekVersion,
    };
  } finally {
    dek.fill(0);
    plaintextBuf.fill(0);
  }
}

export interface DecryptProviderSecretInput {
  readonly orgId: string;
  readonly providerAccountId: string;
  readonly kekVersion: number;
  readonly ciphertext: Buffer;
  readonly nonce: Buffer;
  readonly authTag: Buffer;
  readonly wrappedDek: Buffer;
}

export function decryptProviderSecret(input: DecryptProviderSecretInput, kek: Buffer): string {
  assertValidKek(kek);
  const aad = buildProviderSecretAad(input.orgId, input.providerAccountId, input.kekVersion);
  const dek = unwrapDekWithKek(input, kek, aad);
  try {
    const plainBuf = decryptPayloadWithDek(input, dek, aad);
    try {
      return plainBuf.toString("utf8");
    } finally {
      plainBuf.fill(0);
    }
  } finally {
    dek.fill(0);
  }
}

/**
 * Re-wrap a provider secret record from `input.kekVersion` (`oldKek`) to `newKekVersion` (`newKek`).
 * Because AAD binds `orgId`, `providerAccountId`, and `kekVersion`, the payload is decrypted with the
 * existing DEK and old AAD and re-encrypted with a fresh nonce and the new AAD, then the DEK is
 * wrapped with `newKek` and the new AAD. Plaintext and DEK buffers are zeroed immediately.
 */
export function rewrapProviderSecret(
  input: DecryptProviderSecretInput,
  oldKek: Buffer,
  newKekVersion: number,
  newKek: Buffer,
): EncryptedProviderSecret {
  assertValidKek(oldKek);
  assertValidKek(newKek);
  const oldAad = buildProviderSecretAad(input.orgId, input.providerAccountId, input.kekVersion);
  const newAad = buildProviderSecretAad(input.orgId, input.providerAccountId, newKekVersion);

  const dek = unwrapDekWithKek(input, oldKek, oldAad);
  let plainBuf: Buffer | null = null;
  try {
    plainBuf = decryptPayloadWithDek(input, dek, oldAad);
    if (plainBuf.length === 0) {
      throw new ProviderSecretCryptoError("secret_decrypt_failed", "decrypted provider secret is empty");
    }
    const { ciphertext, nonce, authTag } = encryptPayloadWithDek(plainBuf, dek, newAad);
    const wrappedDek = wrapDekWithKek(dek, newKek, newAad);
    return {
      ciphertext,
      nonce,
      authTag,
      wrappedDek,
      kekVersion: newKekVersion,
    };
  } finally {
    dek.fill(0);
    plainBuf?.fill(0);
  }
}

export interface KekFileStats {
  isFile(): boolean;
  isSymbolicLink(): boolean;
  mode: number;
}

export interface KekDirStats {
  isDirectory(): boolean;
}

export interface KekLoaderFs {
  statSync(p: string): KekDirStats;
  lstatSync(p: string): KekFileStats;
  readdirSync(p: string): string[];
  readFileSync(p: string, encoding: "utf8"): string;
}

export interface KekStoreConfig {
  readonly dir: string | null;
  readonly currentVersion: number | null;
}

export interface LoadKekStoreDeps {
  readonly fs?: KekLoaderFs;
  readonly platform?: NodeJS.Platform;
}

export interface KekStore {
  readonly enabled: boolean;
  readonly currentVersion: number | null;
  readonly availableVersions: readonly number[];
  readonly warnings: readonly string[];
  isAvailableForEncrypt(): boolean;
  getCurrent(): { readonly version: number; readonly kek: Buffer } | null;
  getKey(version: number): Buffer | null;
  destroy(): void;
}

export function parseKekHexContent(raw: string): Buffer | null {
  const trimmed = raw.replace(/[\r\n]+$/, "");
  if (!KEK_HEX_RE.test(trimmed)) {
    return null;
  }
  const buf = Buffer.from(trimmed, "hex");
  if (buf.length !== KEK_BYTES) {
    buf.fill(0);
    return null;
  }
  return buf;
}

export function kekConfigFromEnv(env: NodeJS.ProcessEnv = process.env): KekStoreConfig {
  const rawDir = env.PROVIDER_SECRET_KEK_DIR?.trim();
  const rawCur = env.PROVIDER_SECRET_KEK_CURRENT?.trim();
  const dir = rawDir && rawDir.length > 0 && !/[\r\n\0]/.test(rawDir) && path.isAbsolute(rawDir) ? rawDir : null;
  let currentVersion: number | null = null;
  if (rawCur && /^[1-9]\d{0,9}$/.test(rawCur)) {
    const n = Number(rawCur);
    if (Number.isSafeInteger(n) && n > 0) {
      currentVersion = n;
    }
  }
  return { dir, currentVersion };
}

class FileKekStore implements KekStore {
  readonly enabled: boolean;
  readonly availableVersions: readonly number[];

  constructor(
    public readonly currentVersion: number | null,
    private readonly keys: Map<number, Buffer>,
    public readonly warnings: readonly string[],
  ) {
    this.enabled = currentVersion !== null && keys.size > 0;
    this.availableVersions = Array.from(keys.keys()).sort((a, b) => a - b);
  }

  isAvailableForEncrypt(): boolean {
    return this.currentVersion !== null && this.keys.has(this.currentVersion);
  }

  getCurrent(): { readonly version: number; readonly kek: Buffer } | null {
    if (this.currentVersion === null) return null;
    const kek = this.keys.get(this.currentVersion);
    if (!kek) return null;
    return { version: this.currentVersion, kek };
  }

  getKey(version: number): Buffer | null {
    if (!Number.isInteger(version) || version <= 0) return null;
    return this.keys.get(version) ?? null;
  }

  destroy(): void {
    for (const buf of this.keys.values()) {
      buf.fill(0);
    }
    this.keys.clear();
  }
}

export function createInMemoryKekStore(
  currentVersion: number | null,
  entries: ReadonlyArray<readonly [number, Buffer]>,
): KekStore {
  const keys = new Map<number, Buffer>();
  for (const [v, buf] of entries) {
    assertValidKek(buf);
    if (!Number.isInteger(v) || v <= 0) {
      throw new ProviderSecretCryptoError("invalid_kek", "KEK version must be a positive integer");
    }
    keys.set(v, Buffer.from(buf));
  }
  return new FileKekStore(currentVersion, keys, []);
}

/**
 * Load all `aidev-kek-v<N>` files from `config.dir`.
 * Missing configuration or missing files never throw — the returned store is disabled / fail-closed
 * so the application continues starting and `env:`/`file:` refs continue working.
 */
export function loadKekStore(config: KekStoreConfig, deps?: LoadKekStoreDeps): KekStore {
  const warnings: string[] = [];
  const keys = new Map<number, Buffer>();

  if (!config.dir || config.currentVersion === null) {
    return new FileKekStore(null, keys, ["kek_store_unconfigured"]);
  }

  const fsImpl: KekLoaderFs = deps?.fs ?? fs;
  const platform = deps?.platform ?? process.platform;

  let dirStat: KekDirStats;
  try {
    dirStat = fsImpl.statSync(config.dir);
  } catch {
    return new FileKekStore(config.currentVersion, keys, ["kek_dir_unavailable"]);
  }
  if (!dirStat.isDirectory()) {
    return new FileKekStore(config.currentVersion, keys, ["kek_dir_not_directory"]);
  }

  let entries: string[];
  try {
    entries = fsImpl.readdirSync(config.dir);
  } catch {
    return new FileKekStore(config.currentVersion, keys, ["kek_dir_unreadable"]);
  }

  for (const entry of entries) {
    const match = KEK_FILE_NAME_RE.exec(entry);
    if (!match) continue;
    const version = Number(match[1]);
    if (!Number.isSafeInteger(version) || version <= 0) continue;

    const fullPath = path.join(config.dir, entry);
    let st: KekFileStats;
    try {
      st = fsImpl.lstatSync(fullPath);
    } catch {
      warnings.push(`${entry}:stat_failed`);
      continue;
    }
    if (st.isSymbolicLink()) {
      warnings.push(`${entry}:symlink_rejected`);
      continue;
    }
    if (!st.isFile()) {
      warnings.push(`${entry}:not_regular_file`);
      continue;
    }
    // On POSIX, reject files with any group/other permission bits (require 0400/0600).
    // Windows NTFS ACLs synthesize 0666 mode bits, so skip POSIX mode check on win32.
    if (platform !== "win32" && (st.mode & 0o077) !== 0) {
      warnings.push(`${entry}:insecure_permissions`);
      continue;
    }

    let raw: string;
    try {
      raw = fsImpl.readFileSync(fullPath, "utf8");
    } catch {
      warnings.push(`${entry}:read_failed`);
      continue;
    }
    const parsed = parseKekHexContent(raw);
    if (!parsed) {
      warnings.push(`${entry}:invalid_format`);
      continue;
    }
    keys.set(version, parsed);
  }

  if (!keys.has(config.currentVersion)) {
    warnings.push(`aidev-kek-v${config.currentVersion}:current_missing`);
  }

  return new FileKekStore(config.currentVersion, keys, warnings);
}
