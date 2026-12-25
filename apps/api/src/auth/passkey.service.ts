import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  PasskeyDeleteResponse,
  PasskeyItem,
  PasskeyRegistrationVerifyRequest,
  PasskeyStepUpVerifyRequest,
  PasskeyStepUpVerifyResponse,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import type { AuthContext } from "../rbac/auth-context";
import { APP_CONFIG, DB_POOL, WEBAUTHN_VERIFIER } from "../tokens";
import { rethrowConflict } from "../validation";
import { STEP_UP_TTL_SECONDS } from "./auth.service";
import type { WebAuthnVerifier } from "./webauthn-verifier";

export const WEBAUTHN_CHALLENGE_TTL_SECONDS = 5 * 60;
/**
 * The first passkey of a user may only be registered from a fresh GitHub sign-in, so a stolen long-lived
 * session cannot bootstrap an attacker-controlled passkey. Later passkeys need a recent step-up with an existing one.
 */
export const FIRST_PASSKEY_FRESH_LOGIN_SECONDS = 15 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{16,256}$/;

function extractChallengeFromClientData(clientDataJSON: string): string | null {
  if (!/^[A-Za-z0-9_-]{16,8192}$/.test(clientDataJSON)) {
    return null;
  }
  try {
    const decoded = Buffer.from(clientDataJSON, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as { challenge?: unknown };
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.challenge === "string" &&
      CHALLENGE_RE.test(parsed.challenge)
    ) {
      return parsed.challenge;
    }
    return null;
  } catch {
    return null;
  }
}

interface CredentialRow {
  id: string;
  label: string | null;
  transports: string[];
  created_at: Date;
  last_used_at: Date | null;
}

function toPasskeyItem(row: CredentialRow): PasskeyItem {
  return {
    id: row.id,
    label: row.label,
    transports: row.transports,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
  };
}

@Injectable()
export class PasskeyService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(WEBAUTHN_VERIFIER) private readonly verifier: WebAuthnVerifier,
  ) {}

  private requireWebAuthnConfig(): { rpId: string; rpName: string; origins: string[] } {
    const w = this.config.webauthn;
    if (!w || !w.enabled || !w.rpId || !w.rpName || w.origins.length === 0) {
      throw new ServiceUnavailableException({ statusCode: 503, message: "passkey_unavailable" });
    }
    return { rpId: w.rpId, rpName: w.rpName, origins: w.origins };
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  }

  /**
   * Registration gate: with no active passkey, the session must come from a sign-in at most
   * FIRST_PASSKEY_FRESH_LOGIN_SECONDS old; with one or more, the session needs a recent step-up.
   */
  private async assertMayRegister(auth: AuthContext): Promise<void> {
    const r = await this.pool.query<{ active: string; fresh: boolean }>(
      `SELECT (SELECT count(*) FROM webauthn_credentials WHERE user_id = $1 AND revoked_at IS NULL) AS active,
              EXISTS (SELECT 1 FROM sessions
                       WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL AND expires_at > now()
                         AND created_at > now() - make_interval(secs => $3)) AS fresh`,
      [auth.userId, auth.sessionId, FIRST_PASSKEY_FRESH_LOGIN_SECONDS],
    );
    const row = r.rows[0];
    if (row && Number(row.active) > 0) {
      if (!(await this.sessionHasRecentStepUp(auth.sessionId))) {
        throw new ForbiddenException({ statusCode: 403, message: "step_up_required" });
      }
      return;
    }
    if (!row?.fresh) {
      throw new ForbiddenException({ statusCode: 403, message: "fresh_login_required" });
    }
  }

  private async sessionHasRecentStepUp(sessionId: string): Promise<boolean> {
    const r = await this.pool.query(
      `SELECT 1
         FROM sessions s
         JOIN webauthn_credentials wc ON wc.id = s.step_up_credential_id
        WHERE s.id = $1
          AND s.revoked_at IS NULL
          AND s.expires_at > now()
          AND s.step_up_at > now() - make_interval(secs => $2)
          AND wc.user_id = s.user_id
          AND wc.revoked_at IS NULL`,
      [sessionId, STEP_UP_TTL_SECONDS],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async listPasskeys(userId: string): Promise<PasskeyItem[]> {
    this.requireWebAuthnConfig();
    const r = await this.pool.query<CredentialRow>(
      `SELECT id, label, transports, created_at, last_used_at
         FROM webauthn_credentials
        WHERE user_id = $1 AND revoked_at IS NULL
        ORDER BY created_at DESC, id DESC`,
      [userId],
    );
    return r.rows.map(toPasskeyItem);
  }

  async startRegistration(auth: AuthContext): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const cfg = this.requireWebAuthnConfig();
    await this.assertMayRegister(auth);
    const existing = await this.pool.query<{ credential_id: string; transports: string[] }>(
      `SELECT credential_id, transports
         FROM webauthn_credentials
        WHERE user_id = $1 AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [auth.userId],
    );

    const options = await this.verifier.generateRegistrationOptions({
      rpName: cfg.rpName,
      rpID: cfg.rpId,
      userName: auth.githubLogin ?? String(auth.githubUserId),
      userID: new Uint8Array(Buffer.from(auth.userId.replace(/-/g, ""), "hex")),
      userDisplayName: auth.githubLogin ?? `GitHub #${auth.githubUserId}`,
      attestationType: "none",
      excludeCredentials: existing.rows.map((r) => ({
        id: r.credential_id,
        transports: r.transports,
      })),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
    });

    await this.tx(async (c) => {
      await c.query(
        `UPDATE webauthn_challenges
            SET used_at = now()
          WHERE session_id = $1 AND purpose = 'registration' AND used_at IS NULL`,
        [auth.sessionId],
      );
      await c.query(
        `INSERT INTO webauthn_challenges (session_id, purpose, challenge, expires_at)
         VALUES ($1, 'registration', $2, now() + make_interval(secs => $3))`,
        [auth.sessionId, options.challenge, WEBAUTHN_CHALLENGE_TTL_SECONDS],
      );
    });

    return options;
  }

  async verifyRegistration(
    auth: AuthContext,
    input: PasskeyRegistrationVerifyRequest,
    requestId: string,
  ): Promise<PasskeyItem> {
    const cfg = this.requireWebAuthnConfig();
    await this.assertMayRegister(auth);
    const challenge = extractChallengeFromClientData(input.response.response.clientDataJSON);
    if (!challenge) {
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    const consumed = await this.pool.query<{ id: string; challenge: string }>(
      `UPDATE webauthn_challenges
          SET used_at = now()
        WHERE session_id = $1
          AND purpose = 'registration'
          AND challenge = $2
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING id, challenge`,
      [auth.sessionId, challenge],
    );
    const challengeRow = consumed.rows[0];
    if (!challengeRow) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_or_expired_challenge" });
    }

    let verifiedResult;
    try {
      verifiedResult = await this.verifier.verifyRegistrationResponse({
        response: input.response as unknown as RegistrationResponseJSON,
        expectedChallenge: challengeRow.challenge,
        expectedOrigin: cfg.origins,
        expectedRPID: cfg.rpId,
        requireUserPresence: true,
        requireUserVerification: true,
      });
    } catch {
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    if (!verifiedResult.verified || !verifiedResult.registrationInfo) {
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    const cred = verifiedResult.registrationInfo.credential;
    const transports = Array.isArray(cred.transports)
      ? cred.transports
      : Array.isArray(input.response.response.transports)
        ? input.response.response.transports
        : [];
    const safeTransports = transports
      .filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 64)
      .slice(0, 16);

    try {
      const created = await this.tx(async (c) => {
        const inserted = await c.query<CredentialRow>(
          `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count, transports)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, label, transports, created_at, last_used_at`,
          [
            auth.userId,
            cred.id,
            input.label ?? null,
            Buffer.from(cred.publicKey),
            cred.counter,
            safeTransports,
          ],
        );
        const row = inserted.rows[0]!;
        await writeAudit(c as unknown as Pool, {
          action: "auth.passkey_registered",
          actorUserId: auth.userId,
          actorGithubUserId: auth.githubUserId,
          targetType: "webauthn_credential",
          targetId: row.id,
          requestId,
          metadata: { credential_id: row.id },
        });
        return row;
      });
      return toPasskeyItem(created);
    } catch (err) {
      rethrowConflict(err, "passkey_already_registered");
    }
  }

  async revokeOwnPasskey(auth: AuthContext, id: string, requestId: string): Promise<PasskeyDeleteResponse> {
    this.requireWebAuthnConfig();
    // Removing a passkey needs a recent step-up, so a stolen session cannot strip the owner's passkeys.
    // A user who lost every passkey asks a platform admin to revoke it (admin passkey revoke).
    if (!(await this.sessionHasRecentStepUp(auth.sessionId))) {
      throw new ForbiddenException({ statusCode: 403, message: "step_up_required" });
    }
    if (!UUID_RE.test(id)) {
      throw new NotFoundException({ statusCode: 404, message: "passkey_not_found" });
    }
    return this.tx(async (c) => {
      const updated = await c.query<{ id: string }>(
        `UPDATE webauthn_credentials
            SET revoked_at = now()
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
          RETURNING id`,
        [id, auth.userId],
      );
      const row = updated.rows[0];
      if (!row) {
        throw new NotFoundException({ statusCode: 404, message: "passkey_not_found" });
      }
      await c.query(
        `UPDATE sessions
            SET step_up_at = NULL,
                step_up_credential_id = NULL
          WHERE step_up_credential_id = $1`,
        [row.id],
      );
      await writeAudit(c as unknown as Pool, {
        action: "auth.passkey_revoked",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "webauthn_credential",
        targetId: row.id,
        requestId,
        metadata: { credential_id: row.id },
      });
      return { id: row.id, revoked: true as const };
    });
  }

  async startStepUp(auth: AuthContext): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const cfg = this.requireWebAuthnConfig();
    const creds = await this.pool.query<{ credential_id: string; transports: string[] }>(
      `SELECT credential_id, transports
         FROM webauthn_credentials
        WHERE user_id = $1 AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [auth.userId],
    );
    if (creds.rows.length === 0) {
      throw new ConflictException({ statusCode: 409, message: "passkey_not_registered" });
    }

    const options = await this.verifier.generateAuthenticationOptions({
      rpID: cfg.rpId,
      allowCredentials: creds.rows.map((r) => ({
        id: r.credential_id,
        transports: r.transports,
      })),
      userVerification: "required",
    });

    await this.tx(async (c) => {
      await c.query(
        `UPDATE webauthn_challenges
            SET used_at = now()
          WHERE session_id = $1 AND purpose = 'step_up' AND used_at IS NULL`,
        [auth.sessionId],
      );
      await c.query(
        `INSERT INTO webauthn_challenges (session_id, purpose, challenge, expires_at)
         VALUES ($1, 'step_up', $2, now() + make_interval(secs => $3))`,
        [auth.sessionId, options.challenge, WEBAUTHN_CHALLENGE_TTL_SECONDS],
      );
    });

    return options;
  }

  async verifyStepUp(
    auth: AuthContext,
    input: PasskeyStepUpVerifyRequest,
    requestId: string,
  ): Promise<PasskeyStepUpVerifyResponse> {
    const cfg = this.requireWebAuthnConfig();
    const challenge = extractChallengeFromClientData(input.response.response.clientDataJSON);
    if (!challenge) {
      await writeAudit(this.pool, {
        action: "auth.step_up_failed",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "session",
        targetId: auth.sessionId,
        requestId,
        metadata: { reason: "invalid_client_data" },
      });
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    const consumed = await this.pool.query<{ id: string; challenge: string }>(
      `UPDATE webauthn_challenges
          SET used_at = now()
        WHERE session_id = $1
          AND purpose = 'step_up'
          AND challenge = $2
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING id, challenge`,
      [auth.sessionId, challenge],
    );
    const challengeRow = consumed.rows[0];
    if (!challengeRow) {
      await writeAudit(this.pool, {
        action: "auth.step_up_failed",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "session",
        targetId: auth.sessionId,
        requestId,
        metadata: { reason: "invalid_or_expired_challenge" },
      });
      throw new BadRequestException({ statusCode: 400, message: "invalid_or_expired_challenge" });
    }

    const credRes = await this.pool.query<{
      id: string;
      credential_id: string;
      public_key: Buffer;
      sign_count: string;
      transports: string[];
      revoked_at: Date | null;
    }>(
      `SELECT id, credential_id, public_key, sign_count::text, transports, revoked_at
         FROM webauthn_credentials
        WHERE credential_id = $1 AND user_id = $2`,
      [input.response.id, auth.userId],
    );
    const cred = credRes.rows[0];
    if (!cred || cred.revoked_at !== null) {
      await writeAudit(this.pool, {
        action: "auth.step_up_failed",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: cred ? "webauthn_credential" : "session",
        targetId: cred ? cred.id : auth.sessionId,
        requestId,
        metadata: {
          ...(cred ? { credential_id: cred.id } : {}),
          reason: cred ? "credential_revoked" : "credential_not_found",
        },
      });
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    const prevCount = Number(cred.sign_count);
    let verifiedResult;
    try {
      verifiedResult = await this.verifier.verifyAuthenticationResponse({
        response: input.response as unknown as AuthenticationResponseJSON,
        expectedChallenge: challengeRow.challenge,
        expectedOrigin: cfg.origins,
        expectedRPID: cfg.rpId,
        credential: {
          id: cred.credential_id,
          publicKey: new Uint8Array(cred.public_key),
          counter: prevCount,
          transports: cred.transports,
        },
        requireUserVerification: true,
      });
    } catch (err) {
      const reason =
        err instanceof Error && /counter/i.test(err.message) ? "sign_count_rollback" : "verification_failed";
      await writeAudit(this.pool, {
        action: "auth.step_up_failed",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "webauthn_credential",
        targetId: cred.id,
        requestId,
        metadata: { credential_id: cred.id, reason },
      });
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    if (!verifiedResult.verified || !verifiedResult.authenticationInfo.userVerified) {
      await writeAudit(this.pool, {
        action: "auth.step_up_failed",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "webauthn_credential",
        targetId: cred.id,
        requestId,
        metadata: { credential_id: cred.id, reason: "verification_failed" },
      });
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    const newCount = verifiedResult.authenticationInfo.newCounter;
    if (!Number.isInteger(newCount) || newCount < 0 || newCount < prevCount) {
      await writeAudit(this.pool, {
        action: "auth.step_up_failed",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "webauthn_credential",
        targetId: cred.id,
        requestId,
        metadata: { credential_id: cred.id, reason: "sign_count_rollback" },
      });
      throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
    }

    const stepUpExpiresAt = await this.tx(async (c) => {
      const credUpd = await c.query(
        `UPDATE webauthn_credentials
            SET sign_count = $2,
                last_used_at = now()
          WHERE id = $1 AND user_id = $3 AND revoked_at IS NULL AND sign_count <= $2`,
        [cred.id, newCount, auth.userId],
      );
      if (credUpd.rowCount === 0) {
        await writeAudit(c as unknown as Pool, {
          action: "auth.step_up_failed",
          actorUserId: auth.userId,
          actorGithubUserId: auth.githubUserId,
          targetType: "webauthn_credential",
          targetId: cred.id,
          requestId,
          metadata: { credential_id: cred.id, reason: "sign_count_rollback" },
        });
        throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
      }
      const sessUpd = await c.query<{ step_up_expires_at: Date }>(
        `UPDATE sessions
            SET step_up_at = now(),
                step_up_credential_id = $2
          WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()
          RETURNING (step_up_at + make_interval(secs => $3)) AS step_up_expires_at`,
        [auth.sessionId, cred.id, STEP_UP_TTL_SECONDS],
      );
      if (!sessUpd.rows[0]) {
        throw new BadRequestException({ statusCode: 400, message: "passkey_verification_failed" });
      }
      await writeAudit(c as unknown as Pool, {
        action: "auth.step_up_succeeded",
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "session",
        targetId: auth.sessionId,
        requestId,
        metadata: { credential_id: cred.id },
      });
      return sessUpd.rows[0].step_up_expires_at;
    });

    return {
      verified: true as const,
      stepUpExpiresAt: stepUpExpiresAt.toISOString(),
    };
  }
}
