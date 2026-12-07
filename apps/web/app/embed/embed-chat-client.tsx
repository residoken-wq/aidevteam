"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  SUPPORT_MESSAGE_MAX_CHARS,
  SUPPORT_SDK_VERSION,
  SupportEmbedHandshakeResponseSchema,
  SupportEmbedMessageCreateResponseSchema,
  SupportEmbedMessageListResponseSchema,
  type SupportEmbedMessage,
} from "@aidevteam/contracts";
import { parseEmbedInitEvent, postEmbedHostEvent } from "../../lib/embed-client";
import styles from "./embed.module.css";

interface EmbedChatClientProps {
  publishableKeyId: string;
  allowedOrigins: string[];
}

type SessionState = "waiting_init" | "connecting" | "ready" | "error";

export function EmbedChatClient({ publishableKeyId, allowedOrigins }: EmbedChatClientProps) {
  const [sessionState, setSessionState] = useState<SessionState>("waiting_init");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [productLabel, setProductLabel] = useState<string | null>(null);
  const [messages, setMessages] = useState<SupportEmbedMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [reloading, setReloading] = useState(false);

  // Security invariant: conversation_token stays strictly in JS memory, never in storage or cookies.
  const conversationTokenRef = useRef<string | null>(null);
  const hostOriginRef = useRef<string | null>(null);
  const handshakeStartedRef = useRef(false);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const parentWin = window.parent !== window ? window.parent : null;
      const initMsg = parseEmbedInitEvent(event, parentWin, publishableKeyId, allowedOrigins);
      if (!initMsg) return;
      if (handshakeStartedRef.current) return;

      handshakeStartedRef.current = true;
      const verifiedOrigin = event.origin;
      hostOriginRef.current = verifiedOrigin;
      setSessionState("connecting");
      setErrorMessage(null);

      void (async () => {
        try {
          const payload: Record<string, unknown> = {
            publishable_key_id: initMsg.publishable_key_id,
            host_origin: verifiedOrigin,
            sdk_version: SUPPORT_SDK_VERSION,
          };
          if (initMsg.identity_token !== undefined) {
            payload.identity_token = initMsg.identity_token;
          }
          if (initMsg.release_version !== undefined) {
            payload.release_version = initMsg.release_version;
          }

          const res = await fetch("/api/support/embed/handshake", {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "omit",
            body: JSON.stringify(payload),
          });

          if (!res.ok) {
            const code =
              res.status === 429
                ? "rate_limited"
                : res.status === 401 || res.status === 403
                  ? "unauthorized"
                  : "handshake_failed";
            setSessionState("error");
            setErrorMessage(
              res.status === 429
                ? "Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút."
                : "Không thể khởi tạo phiên hỗ trợ.",
            );
            postEmbedHostEvent(parentWin, verifiedOrigin, {
              type: "aidev-support:error",
              code,
            });
            return;
          }

          const json: unknown = await res.json();
          const parsed = SupportEmbedHandshakeResponseSchema.safeParse(json);
          if (!parsed.success) {
            setSessionState("error");
            setErrorMessage("Phản hồi khởi tạo phiên không hợp lệ.");
            postEmbedHostEvent(parentWin, verifiedOrigin, {
              type: "aidev-support:error",
              code: "invalid_response",
            });
            return;
          }

          conversationTokenRef.current = parsed.data.conversation_token;
          setProductLabel(`${parsed.data.product_slug} · ${parsed.data.environment}`);
          setMessages(parsed.data.messages);
          setSessionState("ready");
          postEmbedHostEvent(parentWin, verifiedOrigin, {
            type: "aidev-support:ready",
            code: "ok",
          });
        } catch {
          setSessionState("error");
          setErrorMessage("Không thể kết nối máy chủ hỗ trợ.");
          postEmbedHostEvent(parentWin, verifiedOrigin, {
            type: "aidev-support:error",
            code: "network_error",
          });
        }
      })();
    }

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      conversationTokenRef.current = null;
    };
  }, [allowedOrigins, publishableKeyId]);

  const reloadMessages = useCallback(async () => {
    const token = conversationTokenRef.current;
    if (!token || reloading) return;
    setReloading(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/support/embed/messages?limit=50", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        credentials: "omit",
        cache: "no-store",
      });
      if (!res.ok) {
        setErrorMessage(
          res.status === 401
            ? "Phiên hỗ trợ đã hết hạn. Vui lòng tải lại trang."
            : "Không thể tải lại tin nhắn.",
        );
        return;
      }
      const json: unknown = await res.json();
      const parsed = SupportEmbedMessageListResponseSchema.safeParse(json);
      if (!parsed.success) {
        setErrorMessage("Dữ liệu tin nhắn không hợp lệ.");
        return;
      }
      setMessages(parsed.data.items);
    } catch {
      setErrorMessage("Lỗi kết nối khi tải lại tin nhắn.");
    } finally {
      setReloading(false);
    }
  }, [reloading]);

  const handleSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const token = conversationTokenRef.current;
      const trimmed = draft.trim();
      if (!token || sending || trimmed.length === 0 || trimmed.length > SUPPORT_MESSAGE_MAX_CHARS) {
        return;
      }
      setSending(true);
      setErrorMessage(null);
      try {
        const res = await fetch("/api/support/embed/messages", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          credentials: "omit",
          body: JSON.stringify({ body: trimmed }),
        });
        if (!res.ok) {
          setErrorMessage(
            res.status === 429
              ? "Bạn gửi quá nhiều tin nhắn. Vui lòng đợi một lát."
              : res.status === 401
                ? "Phiên hỗ trợ đã hết hạn. Vui lòng tải lại trang."
                : "Không thể gửi tin nhắn.",
          );
          return;
        }
        const json: unknown = await res.json();
        const parsed = SupportEmbedMessageCreateResponseSchema.safeParse(json);
        if (!parsed.success) {
          setErrorMessage("Phản hồi gửi tin nhắn không hợp lệ.");
          return;
        }
        setMessages((prev) => [...prev, parsed.data.user_message, parsed.data.system_message]);
        setDraft("");
      } catch {
        setErrorMessage("Lỗi kết nối khi gửi tin nhắn.");
      } finally {
        setSending(false);
      }
    },
    [draft, sending],
  );

  const trimmedLength = draft.trim().length;
  const canSend =
    sessionState === "ready" &&
    !sending &&
    trimmedLength > 0 &&
    trimmedLength <= SUPPORT_MESSAGE_MAX_CHARS;

  return (
    <main className={styles.embedShell}>
      <header className={styles.embedHeader}>
        <div className={styles.embedTitleGroup}>
          <h1 className={styles.embedTitle}>Hỗ trợ sản phẩm</h1>
          <p className={styles.embedSubtitle}>
            {productLabel ?? "Trợ lý tiếp nhận hội thoại"}
          </p>
        </div>
        <button
          type="button"
          className={styles.reloadButton}
          onClick={() => void reloadMessages()}
          disabled={sessionState !== "ready" || reloading}
        >
          {reloading ? "Đang tải..." : "Tải lại"}
        </button>
      </header>

      {sessionState === "waiting_init" || sessionState === "connecting" ? (
        <div className={styles.statusBanner} role="status">
          Đang kết nối phiên hỗ trợ...
        </div>
      ) : null}

      {errorMessage ? (
        <div className={styles.errorBanner} role="alert">
          {errorMessage}
        </div>
      ) : null}

      <ul className={styles.messageList} role="log" aria-live="polite" aria-label="Danh sách tin nhắn">
        {messages.length === 0 && sessionState === "ready" ? (
          <li className={styles.emptyState}>Chưa có tin nhắn nào. Hãy nhập nội dung bên dưới.</li>
        ) : (
          messages.map((msg) => (
            <li
              key={msg.id}
              data-testid={`embed-message-${msg.role}`}
              className={`${styles.messageItem} ${
                msg.role === "end_user" ? styles.messageUser : styles.messageSystem
              }`}
            >
              <div className={styles.messageMeta}>
                <span>{msg.role === "end_user" ? "Bạn" : "Hệ thống"}</span>
              </div>
              <p className={styles.messageBody}>{msg.body}</p>
            </li>
          ))
        )}
      </ul>

      <form className={styles.composer} onSubmit={(e) => void handleSubmit(e)}>
        <label htmlFor="embed-message-input" className={styles.composerLabel}>
          Tin nhắn hỗ trợ
        </label>
        <textarea
          id="embed-message-input"
          className={styles.composerInput}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={SUPPORT_MESSAGE_MAX_CHARS}
          placeholder="Nhập nội dung cần hỗ trợ (tối đa 4000 ký tự)..."
          disabled={sessionState !== "ready" || sending}
        />
        <div className={styles.composerFooter}>
          <span className={styles.charCount}>
            {draft.length}/{SUPPORT_MESSAGE_MAX_CHARS}
          </span>
          <button type="submit" className={styles.sendButton} disabled={!canSend}>
            {sending ? "Đang gửi..." : "Gửi"}
          </button>
        </div>
      </form>
    </main>
  );
}
