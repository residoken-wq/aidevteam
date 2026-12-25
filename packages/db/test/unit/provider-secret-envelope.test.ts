import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ProviderSecretCryptoError,
  WRAPPED_DEK_TOTAL_BYTES,
  buildProviderSecretAad,
  createInMemoryKekStore,
  decryptProviderSecret,
  encryptProviderSecret,
  kekConfigFromEnv,
  loadKekStore,
  parseKekHexContent,
  rewrapProviderSecret,
} from "../../src/provider-secret-envelope";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ACCT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const makeTestApiKey = (suffix: string) => ["sk", "ant", "test"].join("-") + "-" + suffix + "x".repeat(24);

describe("provider-secret-envelope", () => {
  it("encrypts and decrypts round-trip and uses fresh random DEK/nonces per encryption", () => {
    const kek = randomBytes(32);
    const apiKey = makeTestApiKey("roundtrip");

    const enc1 = encryptProviderSecret({
      plaintext: apiKey,
      orgId: ORG_A,
      providerAccountId: ACCT_A,
      kekVersion: 1,
      kek,
    });
    const enc2 = encryptProviderSecret({
      plaintext: apiKey,
      orgId: ORG_A,
      providerAccountId: ACCT_A,
      kekVersion: 1,
      kek,
    });

    expect(enc1.nonce.length).toBe(12);
    expect(enc1.authTag.length).toBe(16);
    expect(enc1.wrappedDek.length).toBe(WRAPPED_DEK_TOTAL_BYTES);
    expect(enc1.ciphertext.equals(enc2.ciphertext)).toBe(false);
    expect(enc1.nonce.equals(enc2.nonce)).toBe(false);
    expect(enc1.wrappedDek.equals(enc2.wrappedDek)).toBe(false);

    expect(
      decryptProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: enc1.ciphertext,
          nonce: enc1.nonce,
          authTag: enc1.authTag,
          wrappedDek: enc1.wrappedDek,
        },
        kek,
      ),
    ).toBe(apiKey);
    expect(
      decryptProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: enc2.ciphertext,
          nonce: enc2.nonce,
          authTag: enc2.authTag,
          wrappedDek: enc2.wrappedDek,
        },
        kek,
      ),
    ).toBe(apiKey);
  });

  it("fails closed on wrong AAD (org, account, kekVersion), wrong auth tag, tampered wrapped_dek, or wrong KEK", () => {
    const kek1 = randomBytes(32);
    const kek2 = randomBytes(32);
    const apiKey = makeTestApiKey("aad");

    const enc = encryptProviderSecret({
      plaintext: apiKey,
      orgId: ORG_A,
      providerAccountId: ACCT_A,
      kekVersion: 1,
      kek: kek1,
    });

    const base = {
      orgId: ORG_A,
      providerAccountId: ACCT_A,
      kekVersion: 1,
      ciphertext: enc.ciphertext,
      nonce: enc.nonce,
      authTag: enc.authTag,
      wrappedDek: enc.wrappedDek,
    };

    // Wrong orgId in AAD
    expect(() => decryptProviderSecret({ ...base, orgId: ORG_B }, kek1)).toThrowError(
      expect.objectContaining({ code: "secret_decrypt_failed" }),
    );
    // Wrong providerAccountId in AAD
    expect(() => decryptProviderSecret({ ...base, providerAccountId: ACCT_B }, kek1)).toThrowError(
      expect.objectContaining({ code: "secret_decrypt_failed" }),
    );
    // Wrong kekVersion in AAD
    expect(() => decryptProviderSecret({ ...base, kekVersion: 2 }, kek1)).toThrowError(
      expect.objectContaining({ code: "secret_decrypt_failed" }),
    );
    // Wrong KEK
    expect(() => decryptProviderSecret(base, kek2)).toThrowError(
      expect.objectContaining({ code: "secret_decrypt_failed" }),
    );
    // Tampered authTag
    const badTag = Buffer.from(enc.authTag);
    badTag[0] = (badTag[0] ?? 0) ^ 0xff;
    expect(() => decryptProviderSecret({ ...base, authTag: badTag }, kek1)).toThrowError(
      expect.objectContaining({ code: "secret_decrypt_failed" }),
    );
    // Tampered ciphertext
    const badCipher = Buffer.from(enc.ciphertext);
    badCipher[0] = (badCipher[0] ?? 0) ^ 0xff;
    expect(() => decryptProviderSecret({ ...base, ciphertext: badCipher }, kek1)).toThrowError(
      expect.objectContaining({ code: "secret_decrypt_failed" }),
    );
    // Tampered wrapped_dek format version
    const badWrappedVer = Buffer.from(enc.wrappedDek);
    badWrappedVer[0] = 2;
    expect(() => decryptProviderSecret({ ...base, wrappedDek: badWrappedVer }, kek1)).toThrowError(
      expect.objectContaining({ code: "invalid_wrapped_dek" }),
    );
    // Invalid KEK length
    expect(() => decryptProviderSecret(base, randomBytes(16))).toThrowError(
      expect.objectContaining({ code: "invalid_kek" }),
    );
  });

  it("validates AAD inputs strictly", () => {
    expect(buildProviderSecretAad(ORG_A.toUpperCase(), ACCT_A, 1).toString("utf8")).toBe(
      `${ORG_A}|${ACCT_A}|1`,
    );
    expect(() => buildProviderSecretAad("not-a-uuid", ACCT_A, 1)).toThrow(ProviderSecretCryptoError);
    expect(() => buildProviderSecretAad(ORG_A, ACCT_A, 0)).toThrow(ProviderSecretCryptoError);
  });

  it("loads all aidev-kek-v<N> files from disk, handles missing config/files fail-closed, and validates permissions", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kek-test-"));
    try {
      const k1Hex = randomBytes(32).toString("hex");
      const k2Hex = randomBytes(32).toString("hex");
      fs.writeFileSync(path.join(tmpDir, "aidev-kek-v1"), `${k1Hex}\n`, { mode: 0o400 });
      fs.writeFileSync(path.join(tmpDir, "aidev-kek-v2"), `${k2Hex}\r\n`, { mode: 0o400 });
      fs.writeFileSync(path.join(tmpDir, "aidev-kek-v0"), `${k1Hex}\n`);
      fs.writeFileSync(path.join(tmpDir, "unrelated.txt"), "ignored");

      const store = loadKekStore({ dir: tmpDir, currentVersion: 2 });
      try {
        expect(store.enabled).toBe(true);
        expect(store.isAvailableForEncrypt()).toBe(true);
        expect(store.availableVersions).toEqual([1, 2]);
        expect(store.getCurrent()?.version).toBe(2);
        expect(store.getCurrent()?.kek.toString("hex")).toBe(k2Hex);
        expect(store.getKey(1)?.toString("hex")).toBe(k1Hex);
        expect(store.getKey(3)).toBeNull();
      } finally {
        store.destroy();
      }

      // Missing current version disables encryption while keeping existing keys
      const missingCur = loadKekStore({ dir: tmpDir, currentVersion: 99 });
      try {
        expect(missingCur.isAvailableForEncrypt()).toBe(false);
        expect(missingCur.getCurrent()).toBeNull();
        expect(missingCur.getKey(1)?.toString("hex")).toBe(k1Hex);
      } finally {
        missingCur.destroy();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Missing config or missing directory -> disabled, never throws
    const unconfigured = loadKekStore({ dir: null, currentVersion: null });
    expect(unconfigured.enabled).toBe(false);
    expect(unconfigured.isAvailableForEncrypt()).toBe(false);
    expect(unconfigured.getCurrent()).toBeNull();

    const missingDir = loadKekStore({ dir: path.join(os.tmpdir(), "nonexistent-kek-dir-xyz"), currentVersion: 1 });
    expect(missingDir.enabled).toBe(false);
    expect(missingDir.isAvailableForEncrypt()).toBe(false);
  });

  it("rejects symlinks, non-regular files, bad hex, and open POSIX group/other permissions", () => {
    const k1Hex = randomBytes(32).toString("hex");
    const files: Record<string, { content: string; mode: number; symlink?: boolean; isFile?: boolean }> = {
      "aidev-kek-v1": { content: k1Hex, mode: 0o100400 },
      "aidev-kek-v2": { content: k1Hex, mode: 0o100644 }, // insecure permissions on POSIX
      "aidev-kek-v3": { content: k1Hex, mode: 0o100400, symlink: true },
      "aidev-kek-v4": { content: k1Hex, mode: 0o040700, isFile: false },
      "aidev-kek-v5": { content: "not-64-hex-chars", mode: 0o100400 },
    };

    const store = loadKekStore(
      { dir: "/run/secrets", currentVersion: 1 },
      {
        platform: "linux",
        fs: {
          statSync: () => ({ isDirectory: () => true }),
          readdirSync: () => Object.keys(files),
          lstatSync: (p) => {
            const name = path.basename(p);
            const f = files[name]!;
            return {
              isSymbolicLink: () => Boolean(f.symlink),
              isFile: () => f.isFile ?? !f.symlink,
              mode: f.mode,
            };
          },
          readFileSync: (p) => files[path.basename(p)]!.content,
        },
      },
    );

    try {
      expect(store.availableVersions).toEqual([1]);
      expect(store.isAvailableForEncrypt()).toBe(true);
      expect(store.warnings).toEqual(
        expect.arrayContaining([
          "aidev-kek-v2:insecure_permissions",
          "aidev-kek-v3:symlink_rejected",
          "aidev-kek-v4:not_regular_file",
          "aidev-kek-v5:invalid_format",
        ]),
      );
    } finally {
      store.destroy();
    }
  });

  it("parses KEK env config and hex format helpers safely", () => {
    expect(kekConfigFromEnv({})).toEqual({ dir: null, currentVersion: null });
    expect(kekConfigFromEnv({ PROVIDER_SECRET_KEK_DIR: "relative/path", PROVIDER_SECRET_KEK_CURRENT: "0" })).toEqual({
      dir: null,
      currentVersion: null,
    });
    expect(
      kekConfigFromEnv({ PROVIDER_SECRET_KEK_DIR: "/run/secrets", PROVIDER_SECRET_KEK_CURRENT: "3" }),
    ).toEqual({ dir: "/run/secrets", currentVersion: 3 });

    expect(parseKekHexContent("short")).toBeNull();
    const valid = randomBytes(32);
    expect(parseKekHexContent(`${valid.toString("hex")}\n`)?.equals(valid)).toBe(true);

    const mem = createInMemoryKekStore(1, [[1, valid]]);
    expect(mem.getCurrent()?.kek.equals(valid)).toBe(true);
    mem.destroy();
    expect(mem.getCurrent()).toBeNull();
  });

  it("rewraps a secret to a new KEK version with new AAD, allows decrypt with new KEK, and rejects old KEK", () => {
    const kek1 = randomBytes(32);
    const kek2 = randomBytes(32);
    const wrongOldKek = randomBytes(32);
    const apiKey = makeTestApiKey("rewrap");

    const v1 = encryptProviderSecret({
      plaintext: apiKey,
      orgId: ORG_A,
      providerAccountId: ACCT_A,
      kekVersion: 1,
      kek: kek1,
    });

    const v2 = rewrapProviderSecret(
      {
        orgId: ORG_A,
        providerAccountId: ACCT_A,
        kekVersion: 1,
        ciphertext: v1.ciphertext,
        nonce: v1.nonce,
        authTag: v1.authTag,
        wrappedDek: v1.wrappedDek,
      },
      kek1,
      2,
      kek2,
    );

    expect(v2.kekVersion).toBe(2);
    expect(v2.nonce.length).toBe(12);
    expect(v2.authTag.length).toBe(16);
    expect(v2.wrappedDek.length).toBe(WRAPPED_DEK_TOTAL_BYTES);
    expect(v2.nonce.equals(v1.nonce)).toBe(false);
    expect(v2.ciphertext.equals(v1.ciphertext)).toBe(false);
    expect(v2.wrappedDek.equals(v1.wrappedDek)).toBe(false);

    // New KEK decrypts the rewrapped record to the original API key
    expect(
      decryptProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: v2.kekVersion,
          ciphertext: v2.ciphertext,
          nonce: v2.nonce,
          authTag: v2.authTag,
          wrappedDek: v2.wrappedDek,
        },
        kek2,
      ),
    ).toBe(apiKey);

    // Old KEK cannot decrypt the rewrapped record (neither at v2 nor at v1)
    expect(() =>
      decryptProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 2,
          ciphertext: v2.ciphertext,
          nonce: v2.nonce,
          authTag: v2.authTag,
          wrappedDek: v2.wrappedDek,
        },
        kek1,
      ),
    ).toThrowError(expect.objectContaining({ code: "secret_decrypt_failed" }));

    expect(() =>
      decryptProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: v2.ciphertext,
          nonce: v2.nonce,
          authTag: v2.authTag,
          wrappedDek: v2.wrappedDek,
        },
        kek1,
      ),
    ).toThrowError(expect.objectContaining({ code: "secret_decrypt_failed" }));

    // New KEK with old kekVersion fails AAD check
    expect(() =>
      decryptProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: v2.ciphertext,
          nonce: v2.nonce,
          authTag: v2.authTag,
          wrappedDek: v2.wrappedDek,
        },
        kek2,
      ),
    ).toThrowError(expect.objectContaining({ code: "secret_decrypt_failed" }));

    // Wrong old KEK fails rewrap
    expect(() =>
      rewrapProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: v1.ciphertext,
          nonce: v1.nonce,
          authTag: v1.authTag,
          wrappedDek: v1.wrappedDek,
        },
        wrongOldKek,
        2,
        kek2,
      ),
    ).toThrowError(expect.objectContaining({ code: "secret_decrypt_failed" }));

    // Invalid KEK length or target version fails closed
    expect(() =>
      rewrapProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: v1.ciphertext,
          nonce: v1.nonce,
          authTag: v1.authTag,
          wrappedDek: v1.wrappedDek,
        },
        kek1,
        0,
        kek2,
      ),
    ).toThrowError(expect.objectContaining({ code: "invalid_aad_input" }));

    expect(() =>
      rewrapProviderSecret(
        {
          orgId: ORG_A,
          providerAccountId: ACCT_A,
          kekVersion: 1,
          ciphertext: v1.ciphertext,
          nonce: v1.nonce,
          authTag: v1.authTag,
          wrappedDek: v1.wrappedDek,
        },
        kek1,
        2,
        randomBytes(16),
      ),
    ).toThrowError(expect.objectContaining({ code: "invalid_kek" }));
  });
});
