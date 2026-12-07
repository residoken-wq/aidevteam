export const SUPPORT_IFRAME_SANDBOX_TOKENS = [
  // Required to execute the embedded chat UI and postMessage/fetch client code.
  "allow-scripts",
  // Required so /embed keeps Control Center's origin for same-origin /api/support/embed/* calls
  // and strict postMessage origin checks (cross-origin host still cannot access iframe DOM).
  "allow-same-origin",
  // Required by HTML sandbox rules so <form onSubmit> fires inside the chat composer
  // (navigation is blocked by CSP form-action 'self').
  "allow-forms",
] as const;

export const SUPPORT_IFRAME_REFERRER_POLICY = "no-referrer" as const;

const PUBLISHABLE_KEY_RE = /^pk_[a-z0-9][a-z0-9_-]{7,63}$/;
const INIT_RETRY_INTERVAL_MS = 100;
const INIT_MAX_ATTEMPTS = 30;

export interface SupportHostEvent {
  readonly type: "aidev-support:ready" | "aidev-support:error";
  readonly code: string;
}

export interface SupportInitPayload {
  readonly type: "aidev-support:init";
  readonly publishable_key_id: string;
  readonly identity_token?: string;
  readonly release_version?: string | null;
}

export interface SupportWidgetOptions {
  readonly baseUrl: string;
  readonly publishableKeyId: string;
  readonly container: HTMLElement;
  readonly getIdentityToken?: () => Promise<string | undefined> | string | undefined;
  readonly releaseVersion?: string | null;
  readonly onReady?: (event: SupportHostEvent) => void;
  readonly onError?: (event: SupportHostEvent) => void;
  readonly title?: string;
}

export interface SupportWidgetHandle {
  unmount: () => void;
}

export function resolveSupportTargetOrigin(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("baseUrl must use https: or http:");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("baseUrl must not include credentials");
  }
  const origin = url.origin;
  if (!origin || origin === "null" || origin === "*") {
    throw new Error("baseUrl must have a valid concrete origin");
  }
  return origin;
}

export function parseSupportHostEvent(
  event: { readonly origin: string; readonly source: unknown; readonly data: unknown },
  expectedOrigin: string,
  expectedSource: unknown,
): SupportHostEvent | null {
  if (!expectedOrigin || expectedOrigin === "*" || event.origin !== expectedOrigin) {
    return null;
  }
  if (!expectedSource || event.source !== expectedSource) {
    return null;
  }
  const raw = event.data;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const keys = Object.keys(raw);
  if (keys.length !== 2 || !keys.includes("type") || !keys.includes("code")) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (record.type !== "aidev-support:ready" && record.type !== "aidev-support:error") {
    return null;
  }
  if (typeof record.code !== "string" || record.code.length === 0 || record.code.length > 64) {
    return null;
  }
  return { type: record.type, code: record.code };
}

export function mountSupportWidget(options: SupportWidgetOptions): SupportWidgetHandle {
  const targetOrigin = resolveSupportTargetOrigin(options.baseUrl);
  if (!PUBLISHABLE_KEY_RE.test(options.publishableKeyId)) {
    throw new Error("Invalid publishableKeyId format");
  }
  if (!options.container) {
    throw new Error("container element is required");
  }

  const doc = options.container.ownerDocument;
  const win = doc.defaultView ?? globalThis;
  const iframe = doc.createElement("iframe");
  iframe.src = `${targetOrigin}/embed?publishable_key_id=${encodeURIComponent(options.publishableKeyId)}`;
  iframe.title = options.title ?? "Hỗ trợ sản phẩm";
  iframe.setAttribute("sandbox", SUPPORT_IFRAME_SANDBOX_TOKENS.join(" "));
  iframe.referrerPolicy = SUPPORT_IFRAME_REFERRER_POLICY;
  iframe.setAttribute("referrerpolicy", SUPPORT_IFRAME_REFERRER_POLICY);

  let unmounted = false;
  let settled = false;
  let retryTimer: ReturnType<typeof setInterval> | null = null;

  const stopRetry = () => {
    if (retryTimer !== null) {
      clearInterval(retryTimer);
      retryTimer = null;
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (unmounted) return;
    const parsed = parseSupportHostEvent(event, targetOrigin, iframe.contentWindow);
    if (!parsed) return;

    settled = true;
    stopRetry();
    if (parsed.type === "aidev-support:ready") {
      options.onReady?.(parsed);
    } else {
      options.onError?.(parsed);
    }
  };

  const postInit = (payload: SupportInitPayload) => {
    if (unmounted || settled) return;
    if (targetOrigin === "*") {
      throw new Error("Refusing wildcard targetOrigin");
    }
    iframe.contentWindow?.postMessage(payload, targetOrigin);
  };

  const onLoad = () => {
    if (unmounted || settled) return;
    stopRetry();

    void (async () => {
      let identityToken: string | undefined;
      if (options.getIdentityToken) {
        try {
          identityToken = await options.getIdentityToken();
        } catch {
          if (!unmounted) {
            settled = true;
            options.onError?.({ type: "aidev-support:error", code: "identity_token_error" });
          }
          return;
        }
      }
      if (unmounted || settled) return;

      const payload: SupportInitPayload = {
        type: "aidev-support:init",
        publishable_key_id: options.publishableKeyId,
        ...(identityToken !== undefined && identityToken !== "" ? { identity_token: identityToken } : {}),
        ...(options.releaseVersion !== undefined ? { release_version: options.releaseVersion } : {}),
      };

      let attempts = 0;
      postInit(payload);
      retryTimer = setInterval(() => {
        attempts += 1;
        if (unmounted || settled || attempts >= INIT_MAX_ATTEMPTS) {
          stopRetry();
          return;
        }
        postInit(payload);
      }, INIT_RETRY_INTERVAL_MS);
    })();
  };

  win.addEventListener("message", onMessage);
  iframe.addEventListener("load", onLoad);
  options.container.appendChild(iframe);

  return {
    unmount: () => {
      if (unmounted) return;
      unmounted = true;
      stopRetry();
      win.removeEventListener("message", onMessage);
      iframe.removeEventListener("load", onLoad);
      iframe.remove();
    },
  };
}
