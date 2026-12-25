"use client";

import type {
  PasskeyDeleteResponse,
  PasskeyItem,
  PasskeyListResponse,
  PasskeyStepUpVerifyResponse,
} from "@aidevteam/contracts";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { sendJson } from "./api-errors";

export type StepUpResult =
  | { ok: true; stepUpExpiresAt: string }
  | { ok: false; status?: number; code?: string; error: string };

export type RegisterPasskeyResult =
  | { ok: true; passkey: PasskeyItem }
  | { ok: false; status?: number; code?: string; error: string };

export type ListPasskeysResult =
  | { ok: true; items: PasskeyItem[] }
  | { ok: false; status?: number; code?: string; error: string };

function formatWebAuthnBrowserError(err: unknown, mode: "registration" | "step_up"): string {
  if (err instanceof WebAuthnError) {
    if (err.code === "ERROR_CEREMONY_ABORTED" || err.name === "AbortError" || err.name === "NotAllowedError") {
      return mode === "registration"
        ? "Đã huỷ hoặc hết thời gian đăng ký passkey."
        : "Đã huỷ hoặc hết thời gian xác thực passkey.";
    }
    if (err.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
      return "Thiết bị này đã được đăng ký passkey trước đó.";
    }
    if (err.code === "ERROR_INVALID_RP_ID" || err.code === "ERROR_INVALID_DOMAIN") {
      return "Cấu hình tên miền (RP ID) không khớp với địa chỉ trang web hiện tại.";
    }
  }
  if (err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError")) {
    return mode === "registration"
      ? "Đã huỷ hoặc hết thời gian đăng ký passkey."
      : "Đã huỷ hoặc hết thời gian xác thực passkey.";
  }
  return mode === "registration"
    ? "Không thể tạo passkey trên trình duyệt. Vui lòng thử lại."
    : "Không thể xác thực passkey trên trình duyệt. Vui lòng thử lại.";
}

export async function listPasskeys(): Promise<ListPasskeysResult> {
  const res = await fetch("/auth/passkeys", { credentials: "same-origin", cache: "no-store" });
  if (res.ok) {
    const data = (await res.json()) as PasskeyListResponse;
    return { ok: true, items: data.items };
  }
  const errBody = (await res.json().catch(() => null)) as { message?: unknown } | null;
  const code = typeof errBody?.message === "string" ? errBody.message : undefined;
  if (res.status === 503 && code === "passkey_unavailable") {
    return { ok: false, status: 503, code, error: "Xác thực passkey chưa được cấu hình trên máy chủ." };
  }
  if (res.status === 401) {
    return { ok: false, status: 401, code, error: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." };
  }
  return { ok: false, status: res.status, code, error: "Không thể tải danh sách passkey." };
}

export async function registerPasskey(label?: string): Promise<RegisterPasskeyResult> {
  if (!browserSupportsWebAuthn()) {
    return {
      ok: false,
      code: "webauthn_unsupported",
      error: "Trình duyệt hiện tại không hỗ trợ passkey (WebAuthn).",
    };
  }

  const optsRes = await sendJson<PublicKeyCredentialCreationOptionsJSON>(
    "POST",
    "/auth/passkeys/registration/options",
    {},
  );
  if (!optsRes.ok) {
    return { ok: false, status: optsRes.status, code: optsRes.code, error: optsRes.error };
  }

  let attestation;
  try {
    attestation = await startRegistration({ optionsJSON: optsRes.data });
  } catch (err) {
    return {
      ok: false,
      code: err instanceof WebAuthnError ? err.code : "webauthn_browser_error",
      error: formatWebAuthnBrowserError(err, "registration"),
    };
  }

  const trimmed = label?.trim();
  const verifyRes = await sendJson<PasskeyItem>("POST", "/auth/passkeys/registration/verify", {
    response: attestation,
    ...(trimmed ? { label: trimmed } : {}),
  });
  if (!verifyRes.ok) {
    return { ok: false, status: verifyRes.status, code: verifyRes.code, error: verifyRes.error };
  }

  return { ok: true, passkey: verifyRes.data };
}

export async function deletePasskey(id: string): Promise<
  | { ok: true; data: PasskeyDeleteResponse }
  | { ok: false; status?: number; code?: string; error: string }
> {
  const res = await sendJson<PasskeyDeleteResponse>("DELETE", `/auth/passkeys/${encodeURIComponent(id)}`);
  if (!res.ok) {
    return { ok: false, status: res.status, code: res.code, error: res.error };
  }
  return { ok: true, data: res.data };
}

/**
 * SEC-2 (ADR-015 §2.3): Perform a WebAuthn passkey step-up bound to the current browser session (5-minute TTL).
 * Intended to be called by SEC-3 before setting/rotating/deleting encrypted provider API keys.
 */
export async function performStepUp(): Promise<StepUpResult> {
  if (!browserSupportsWebAuthn()) {
    return {
      ok: false,
      code: "webauthn_unsupported",
      error: "Trình duyệt hiện tại không hỗ trợ passkey (WebAuthn).",
    };
  }

  const optsRes = await sendJson<PublicKeyCredentialRequestOptionsJSON>("POST", "/auth/step-up/options", {});
  if (!optsRes.ok) {
    return { ok: false, status: optsRes.status, code: optsRes.code, error: optsRes.error };
  }

  let assertion;
  try {
    assertion = await startAuthentication({ optionsJSON: optsRes.data });
  } catch (err) {
    return {
      ok: false,
      code: err instanceof WebAuthnError ? err.code : "webauthn_browser_error",
      error: formatWebAuthnBrowserError(err, "step_up"),
    };
  }

  const verifyRes = await sendJson<PasskeyStepUpVerifyResponse>("POST", "/auth/step-up/verify", {
    response: assertion,
  });
  if (!verifyRes.ok) {
    return { ok: false, status: verifyRes.status, code: verifyRes.code, error: verifyRes.error };
  }

  return { ok: true, stepUpExpiresAt: verifyRes.data.stepUpExpiresAt };
}
