import { describe, expect, it, vi } from "vitest";
import { parseEmbedInitEvent, postEmbedHostEvent } from "./embed-client";

const ALLOWED = ["https://app.example.com", "http://127.0.0.1:4100"];
const KEY_ID = "pk_stg_demoerp01";

describe("embed postMessage filtering (P8-02B)", () => {
  const parentWin = { id: "parent" };
  const otherWin = { id: "other" };

  it("accepts valid aidev-support:init from exact parent source and allowed origin", () => {
    const parsed = parseEmbedInitEvent(
      {
        origin: "https://app.example.com",
        source: parentWin,
        data: {
          type: "aidev-support:init",
          publishable_key_id: KEY_ID,
          release_version: "1.4.0",
        },
      },
      parentWin,
      KEY_ID,
      ALLOWED,
    );

    expect(parsed).toEqual({
      type: "aidev-support:init",
      publishable_key_id: KEY_ID,
      release_version: "1.4.0",
    });
  });

  it("silently rejects messages with wrong source, disallowed origin, bad schema, or wrong key", () => {
    const validData = { type: "aidev-support:init", publishable_key_id: KEY_ID };

    // Wrong source / null parent
    expect(
      parseEmbedInitEvent({ origin: "https://app.example.com", source: otherWin, data: validData }, parentWin, KEY_ID, ALLOWED),
    ).toBeNull();
    expect(
      parseEmbedInitEvent({ origin: "https://app.example.com", source: parentWin, data: validData }, null, KEY_ID, ALLOWED),
    ).toBeNull();

    // Disallowed origins (attacker, prefix trick, http non-local)
    for (const badOrigin of [
      "https://evil.example.com",
      "https://app.example.com.evil.test",
      "http://app.example.com",
      "null",
      "*",
    ]) {
      expect(
        parseEmbedInitEvent({ origin: badOrigin, source: parentWin, data: validData }, parentWin, KEY_ID, ALLOWED),
      ).toBeNull();
    }

    // Invalid schema (extra field, wrong type)
    expect(
      parseEmbedInitEvent(
        { origin: "https://app.example.com", source: parentWin, data: { ...validData, extra: "x" } },
        parentWin,
        KEY_ID,
        ALLOWED,
      ),
    ).toBeNull();
    expect(
      parseEmbedInitEvent(
        { origin: "https://app.example.com", source: parentWin, data: { type: "other", publishable_key_id: KEY_ID } },
        parentWin,
        KEY_ID,
        ALLOWED,
      ),
    ).toBeNull();

    // Mismatched publishable_key_id
    expect(
      parseEmbedInitEvent(
        {
          origin: "https://app.example.com",
          source: parentWin,
          data: { type: "aidev-support:init", publishable_key_id: "pk_stg_otherkey99" },
        },
        parentWin,
        KEY_ID,
        ALLOWED,
      ),
    ).toBeNull();
  });

  it("postEmbedHostEvent never uses '*' and only sends strict ready/error payloads", () => {
    const postMessage = vi.fn();
    const target = { postMessage };

    expect(postEmbedHostEvent(target, "*", { type: "aidev-support:ready", code: "ok" })).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();

    expect(
      postEmbedHostEvent(
        target,
        "https://app.example.com",
        { type: "aidev-support:ready", code: "ok", conversation_token: "secret" } as unknown as {
          type: "aidev-support:ready";
          code: string;
        },
      ),
    ).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();

    expect(postEmbedHostEvent(target, "https://app.example.com", { type: "aidev-support:ready", code: "ok" })).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: "aidev-support:ready", code: "ok" }, "https://app.example.com");
  });
});
