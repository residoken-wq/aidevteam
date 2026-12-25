import { Controller, Get, type INestApplication } from "@nestjs/common";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { Authenticated, requireRecentStepUp } from "../../src/rbac/decorators";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const RP_ID = "cc.example.com";
const RP_NAME = "AI Dev Team Control Center";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

@Controller("sec2-step-up-probe")
class StepUpProbeController {
  @Authenticated()
  @requireRecentStepUp()
  @Get("sensitive")
  sensitive() {
    return { ok: true };
  }
}

interface VirtualAuthenticator {
  credentialId: string;
  credIdBytes: Buffer;
  privateKey: KeyObject;
  cosePublicKeyBytes: Buffer;
  counter: number;
}

function createVirtualAuthenticator(): VirtualAuthenticator {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const coseMap = new Map<number, unknown>([
    [1, 2], // kty: EC2
    [3, -7], // alg: ES256
    [-1, 1], // crv: P-256
    [-2, Buffer.from(jwk.x, "base64url")],
    [-3, Buffer.from(jwk.y, "base64url")],
  ]);
  const cosePublicKeyBytes = Buffer.from(isoCBOR.encode(coseMap as never));
  const credIdBytes = randomBytes(32);
  return {
    credentialId: credIdBytes.toString("base64url"),
    credIdBytes,
    privateKey,
    cosePublicKeyBytes,
    counter: 0,
  };
}

function buildRegistrationResponse(
  auth: VirtualAuthenticator,
  opts: { challenge: string; origin?: string; rpId?: string; userVerified?: boolean },
) {
  const rpIdHash = createHash("sha256").update(opts.rpId ?? RP_ID, "utf8").digest();
  const flags = Buffer.from([0x01 | (opts.userVerified === false ? 0x00 : 0x04) | 0x40]); // UP + UV + AT
  const signCount = Buffer.alloc(4);
  signCount.writeUInt32BE(auth.counter, 0);
  const aaguid = Buffer.alloc(16, 0);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(auth.credIdBytes.length, 0);
  const authData = Buffer.concat([rpIdHash, flags, signCount, aaguid, credLen, auth.credIdBytes, auth.cosePublicKeyBytes]);
  const attestationObject = Buffer.from(
    isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]) as never,
    ),
  ).toString("base64url");

  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: "webauthn.create",
      challenge: opts.challenge,
      origin: opts.origin ?? ORIGIN,
      crossOrigin: false,
    }),
    "utf8",
  ).toString("base64url");

  return {
    id: auth.credentialId,
    rawId: auth.credentialId,
    type: "public-key" as const,
    response: {
      clientDataJSON,
      attestationObject,
      transports: ["internal"],
    },
    clientExtensionResults: {},
  };
}

function buildAuthenticationResponse(
  auth: VirtualAuthenticator,
  opts: { challenge: string; origin?: string; rpId?: string; userVerified?: boolean; counter?: number },
) {
  const nextCounter = opts.counter ?? ++auth.counter;
  const rpIdHash = createHash("sha256").update(opts.rpId ?? RP_ID, "utf8").digest();
  const flags = Buffer.from([0x01 | (opts.userVerified === false ? 0x00 : 0x04)]); // UP + UV
  const signCount = Buffer.alloc(4);
  signCount.writeUInt32BE(nextCounter, 0);
  const authenticatorData = Buffer.concat([rpIdHash, flags, signCount]);

  const clientDataBytes = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: opts.challenge,
      origin: opts.origin ?? ORIGIN,
      crossOrigin: false,
    }),
    "utf8",
  );
  const clientDataHash = createHash("sha256").update(clientDataBytes).digest();
  const signature = sign("sha256", Buffer.concat([authenticatorData, clientDataHash]), auth.privateKey);

  return {
    id: auth.credentialId,
    rawId: auth.credentialId,
    type: "public-key" as const,
    response: {
      clientDataJSON: clientDataBytes.toString("base64url"),
      authenticatorData: authenticatorData.toString("base64url"),
      signature: signature.toString("base64url"),
    },
    clientExtensionResults: {},
  };
}

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is required (database name must end with _test)");
  if (!/_test$/.test(new URL(url).pathname.slice(1))) throw new Error("refusing to run: database name must end with _test");
  return createPool(url, { max: 5 });
}

let pool: Pool;
let app: INestApplication;
let disabledApp: INestApplication;

async function createSessionFor(githubUserId: number): Promise<{ token: string; sessionId: string; userId: string }> {
  const token = randomBytes(32).toString("base64url");
  const uRes = await pool.query<{ id: string }>(
    `INSERT INTO users (github_user_id, github_login)
     VALUES ($1, $2)
     ON CONFLICT (github_user_id) DO UPDATE SET github_login = EXCLUDED.github_login
     RETURNING id`,
    [githubUserId, `test-user-${githubUserId}`],
  );
  const userId = uRes.rows[0]!.id;
  const sRes = await pool.query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '1 hour')
     RETURNING id`,
    [userId, createHash("sha256").update(token).digest()],
  );
  return { token, sessionId: sRes.rows[0]!.id, userId };
}

beforeAll(async () => {
  pool = testDbPool();
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  app = await createApp({
    config: testConfig({
      webauthn: {
        enabled: true,
        rpId: RP_ID,
        rpName: RP_NAME,
        origins: [ORIGIN],
      },
    }),
    pool,
    githubClient: noGithub,
    extraControllers: [StepUpProbeController],
  });
  await app.init();

  disabledApp = await createApp({
    config: testConfig({
      webauthn: {
        enabled: false,
        rpId: null,
        rpName: null,
        origins: [],
      },
    }),
    pool,
    githubClient: noGithub,
  });
  await disabledApp.init();
});

afterAll(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (pool) await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM webauthn_challenges");
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM webauthn_credentials");
});

describe("WebAuthn passkeys & step-up integration (SEC-2)", () => {
  it("returns 503 passkey_unavailable on all passkey/step-up endpoints when RP config is missing", async () => {
    const s = await createSessionFor(900000001);
    const cookie = `${SESSION_COOKIE}=${s.token}`;

    const r1 = await request(disabledApp.getHttpServer()).get("/auth/passkeys").set("Cookie", cookie).expect(503);
    expect(r1.body.message).toBe("passkey_unavailable");

    const r2 = await request(disabledApp.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", cookie)
      .send({})
      .expect(503);
    expect(r2.body.message).toBe("passkey_unavailable");

    const r3 = await request(disabledApp.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", cookie)
      .send({})
      .expect(503);
    expect(r3.body.message).toBe("passkey_unavailable");

    const r4 = await request(disabledApp.getHttpServer())
      .delete("/auth/passkeys/00000000-0000-0000-0000-000000000000")
      .set("Origin", ORIGIN)
      .set("Cookie", cookie)
      .expect(503);
    expect(r4.body.message).toBe("passkey_unavailable");
  });

  it("registers a passkey with real @simplewebauthn/server verification, enforces CSRF & user isolation, and hides public_key", async () => {
    const userA = await createSessionFor(900000001);
    const userB = await createSessionFor(900000002);
    const auth = createVirtualAuthenticator();

    // Missing Origin -> 403 CSRF
    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(403);

    const optRes = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);

    expect(optRes.body.rp.id).toBe(RP_ID);
    expect(optRes.body.authenticatorSelection.userVerification).toBe("required");
    const challenge = optRes.body.challenge as string;

    // Register
    const regPayload = buildRegistrationResponse(auth, { challenge });
    const regRes = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({ response: regPayload, label: "MacBook Touch ID" })
      .expect(201);

    expect(regRes.body).toMatchObject({
      label: "MacBook Touch ID",
      transports: ["internal"],
    });
    expect("publicKey" in regRes.body).toBe(false);
    expect("public_key" in regRes.body).toBe(false);
    const passkeyId = regRes.body.id as string;

    // Replaying the same attestation is rejected. The user now has a passkey, so the registration gate
    // (step-up required for any further passkey) refuses it before the single-use challenge check.
    const replay = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({ response: regPayload })
      .expect(403);
    expect(replay.body.message).toBe("step_up_required");

    // List returns passkey without public key
    const listRes = await request(app.getHttpServer())
      .get("/auth/passkeys")
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .expect(200);
    expect(listRes.body.items).toHaveLength(1);
    expect(listRes.body.items[0].id).toBe(passkeyId);
    expect("publicKey" in listRes.body.items[0]).toBe(false);

    // User B (no step-up) cannot delete User A's passkey
    await request(app.getHttpServer())
      .delete(`/auth/passkeys/${passkeyId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userB.token}`)
      .expect(403);
    // User A without a recent step-up cannot delete their own passkey either
    const noStepDelete = await request(app.getHttpServer())
      .delete(`/auth/passkeys/${passkeyId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .expect(403);
    expect(noStepDelete.body.message).toBe("step_up_required");
    const stillThere = await pool.query("SELECT 1 FROM webauthn_credentials WHERE id = $1 AND revoked_at IS NULL", [passkeyId]);
    expect(stillThere.rowCount).toBe(1);

    // Audit recorded only id, no challenge/publicKey
    const audits = await pool.query<{ action: string; target_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, target_id, metadata FROM audit_events WHERE action = 'auth.passkey_registered' AND target_id = $1",
      [passkeyId],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toEqual({
      action: "auth.passkey_registered",
      target_id: passkeyId,
      metadata: { credential_id: passkeyId },
    });
    expect(JSON.stringify(audits.rows)).not.toContain(challenge);
  });

  it("gates registration: first passkey needs a fresh sign-in, later passkeys need a recent step-up", async () => {
    const stale = await createSessionFor(900000011);
    await pool.query("UPDATE sessions SET created_at = now() - interval '20 minutes' WHERE id = $1", [stale.sessionId]);
    const staleRes = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${stale.token}`)
      .send({})
      .expect(403);
    expect(staleRes.body.message).toBe("fresh_login_required");

    // Fresh session registers the first passkey.
    const fresh = await createSessionFor(900000012);
    const auth = createVirtualAuthenticator();
    const opt = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${fresh.token}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${fresh.token}`)
      .send({ response: buildRegistrationResponse(auth, { challenge: opt.body.challenge }) })
      .expect(201);

    // A second (e.g. stolen) session of the same user cannot add another passkey without step-up.
    const other = await createSessionFor(900000012);
    const second = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${other.token}`)
      .send({})
      .expect(403);
    expect(second.body.message).toBe("step_up_required");

    // After a step-up with the existing passkey, the session may register another one.
    const stepOpt = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${fresh.token}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${fresh.token}`)
      .send({ response: buildAuthenticationResponse(auth, { challenge: stepOpt.body.challenge, counter: 1 }) })
      .expect(200);
    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${fresh.token}`)
      .send({})
      .expect(200);
  });

  it("rejects wrong origin, wrong RP ID, expired challenge, and missing userVerification on registration and step-up", async () => {
    const userA = await createSessionFor(900000001);
    const auth = createVirtualAuthenticator();

    // 1. Wrong origin on registration -> rejected, challenge consumed (cannot reuse!)
    const regOpt1 = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({
        response: buildRegistrationResponse(auth, {
          challenge: regOpt1.body.challenge,
          origin: "https://evil.example.net",
        }),
      })
      .expect(400);

    // Reusing challenge from failed attempt -> rejected
    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({ response: buildRegistrationResponse(auth, { challenge: regOpt1.body.challenge }) })
      .expect(400);

    // 2. Wrong RP ID on registration -> rejected
    const regOpt2 = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({
        response: buildRegistrationResponse(auth, {
          challenge: regOpt2.body.challenge,
          rpId: "evil.example.net",
        }),
      })
      .expect(400);

    // 3. Expired registration challenge -> rejected
    const regOpt3 = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);
    await pool.query(
      "UPDATE webauthn_challenges SET created_at = now() - interval '10 minutes', expires_at = now() - interval '1 minute' WHERE session_id = $1 AND used_at IS NULL",
      [userA.sessionId],
    );
    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({ response: buildRegistrationResponse(auth, { challenge: regOpt3.body.challenge }) })
      .expect(400);

    // Valid registration now
    const regOpt4 = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({ response: buildRegistrationResponse(auth, { challenge: regOpt4.body.challenge }) })
      .expect(201);

    const beforeFailedCount = (
      await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE action = 'auth.step_up_failed'")
    ).rows[0]!.n;

    // 4. Step-up wrong origin -> 400 + step_up_failed audit
    const stepOpt1 = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);
    expect(stepOpt1.body.userVerification).toBe("required");

    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOpt1.body.challenge,
          origin: "https://evil.example.net",
        }),
      })
      .expect(400);

    // 5. Step-up wrong RP ID -> 400
    const stepOpt2 = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOpt2.body.challenge,
          rpId: "evil.example.net",
        }),
      })
      .expect(400);

    // 6. Step-up without UV flag -> 400
    const stepOpt3 = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${userA.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOpt3.body.challenge,
          userVerified: false,
        }),
      })
      .expect(400);

    const failedAudits = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'auth.step_up_failed'",
    );
    expect(failedAudits.rows[0]!.n - beforeFailedCount).toBe(3);
  });

  it("enforces session binding, 5-minute TTL, sign_count rollback rejection, and revoked passkey rejection", async () => {
    const sessA1 = await createSessionFor(900000001);
    const sessA2 = await createSessionFor(900000001); // Same user, DIFFERENT session!
    const auth = createVirtualAuthenticator();

    // Register passkey on sessA1
    const regOpt = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({})
      .expect(200);
    const regRes = await request(app.getHttpServer())
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({ response: buildRegistrationResponse(auth, { challenge: regOpt.body.challenge }) })
      .expect(201);
    const passkeyId = regRes.body.id as string;

    // Without step-up -> 403 step_up_required
    const noStepRes = await request(app.getHttpServer())
      .get("/sec2-step-up-probe/sensitive")
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .expect(403);
    expect(noStepRes.body.message).toBe("step_up_required");

    // Step-up on sessA1 with counter = 5
    const stepOpt = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({})
      .expect(200);
    const stepRes = await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOpt.body.challenge,
          counter: 5,
        }),
      })
      .expect(200);
    expect(stepRes.body.verified).toBe(true);

    // sign_count updated to 5
    const credRow = await pool.query<{ sign_count: string }>(
      "SELECT sign_count::text FROM webauthn_credentials WHERE id = $1",
      [passkeyId],
    );
    expect(Number(credRow.rows[0]!.sign_count)).toBe(5);

    // Step-up works on sessA1
    await request(app.getHttpServer())
      .get("/sec2-step-up-probe/sensitive")
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .expect(200);

    // Step-up of sessA1 MUST NOT work on sessA2 (even for same user!)
    const otherSessRes = await request(app.getHttpServer())
      .get("/sec2-step-up-probe/sensitive")
      .set("Cookie", `${SESSION_COOKIE}=${sessA2.token}`)
      .expect(403);
    expect(otherSessRes.body.message).toBe("step_up_required");

    // sign_count rollback (counter = 3 < 5) -> rejected + audited
    const stepOptRollback = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOptRollback.body.challenge,
          counter: 3,
        }),
      })
      .expect(400);
    const rollbackAudit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'auth.step_up_failed' ORDER BY id DESC LIMIT 1",
    );
    expect(rollbackAudit.rows[0]?.metadata.reason).toBe("sign_count_rollback");

    // Step-up expired (> 5 minutes) -> 403 step_up_required
    await pool.query(
      "UPDATE sessions SET step_up_at = now() - interval '6 minutes' WHERE id = $1",
      [sessA1.sessionId],
    );
    const expiredRes = await request(app.getHttpServer())
      .get("/sec2-step-up-probe/sensitive")
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .expect(403);
    expect(expiredRes.body.message).toBe("step_up_required");

    // Re-step-up, then revoke passkey -> both guarded route and future step-up are rejected
    const stepOptRe = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOptRe.body.challenge,
          counter: 6,
        }),
      })
      .expect(200);

    // Prepare a step-up challenge before revoking, then revoke the passkey
    const stepOptBeforeRevoke = await request(app.getHttpServer())
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/auth/passkeys/${passkeyId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .expect(200);

    // Active step-up invalidated when passkey revoked
    await request(app.getHttpServer())
      .get("/sec2-step-up-probe/sensitive")
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .expect(403);

    // Revoked passkey cannot be used for step-up
    await request(app.getHttpServer())
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", `${SESSION_COOKIE}=${sessA1.token}`)
      .send({
        response: buildAuthenticationResponse(auth, {
          challenge: stepOptBeforeRevoke.body.challenge,
          counter: 7,
        }),
      })
      .expect(400);
  });
});
