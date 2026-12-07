import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SUPPORT_IFRAME_REFERRER_POLICY,
  SUPPORT_IFRAME_SANDBOX_TOKENS,
  mountSupportWidget,
  parseSupportHostEvent,
  resolveSupportTargetOrigin,
} from "../dist/index.js";

function createFakeDom() {
  const winListeners = {};
  const iframeListeners = {};
  const attributes = new Map();
  const postMessageCalls = [];
  let removeCount = 0;

  const iframeWindow = {
    id: "iframe-win",
    postMessage: (payload, targetOrigin) => {
      postMessageCalls.push({ payload, targetOrigin });
    },
  };
  const iframe = {
    src: "",
    title: "",
    referrerPolicy: "",
    contentWindow: iframeWindow,
    setAttribute: (k, v) => attributes.set(k, v),
    getAttribute: (k) => attributes.get(k) ?? null,
    addEventListener: (type, fn) => {
      iframeListeners[type] = iframeListeners[type] ?? [];
      iframeListeners[type].push(fn);
    },
    removeEventListener: (type, fn) => {
      iframeListeners[type] = (iframeListeners[type] ?? []).filter((f) => f !== fn);
    },
    remove: () => {
      removeCount += 1;
    },
  };

  const fakeWindow = {
    addEventListener: (type, fn) => {
      winListeners[type] = winListeners[type] ?? [];
      winListeners[type].push(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners[type] = (winListeners[type] ?? []).filter((f) => f !== fn);
    },
    dispatchMessage: (event) => {
      for (const fn of winListeners.message ?? []) fn(event);
    },
  };

  const container = {
    children: [],
    ownerDocument: {
      defaultView: fakeWindow,
      createElement: (tag) => {
        assert.equal(tag, "iframe");
        return iframe;
      },
    },
    appendChild: (el) => {
      container.children.push(el);
      return el;
    },
  };

  const triggerLoad = () => {
    for (const fn of iframeListeners.load ?? []) fn({});
  };

  return {
    container,
    iframe,
    attributes,
    postMessageCalls,
    getRemoveCount: () => removeCount,
    fakeWindow,
    winListeners,
    triggerLoad,
  };
}

describe("@aidevteam/support-sdk (P8-02B)", () => {
  it("resolves exact target origin and rejects unsafe baseUrl", () => {
    assert.equal(resolveSupportTargetOrigin("https://support.example.com/some/path?x=1"), "https://support.example.com");
    assert.equal(resolveSupportTargetOrigin("http://127.0.0.1:3910"), "http://127.0.0.1:3910");
    assert.throws(() => resolveSupportTargetOrigin("javascript:alert(1)"));
    assert.throws(() => resolveSupportTargetOrigin("https://user:pass@support.example.com"));
  });

  it("mounts iframe with minimal sandbox/referrerpolicy, posts init to exact targetOrigin (never '*'), and cleans up on unmount", async () => {
    const dom = createFakeDom();
    const readyEvents = [];
    const errorEvents = [];

    const handle = mountSupportWidget({
      baseUrl: "https://support.example.com",
      publishableKeyId: "pk_stg_demoerp01",
      container: dom.container,
      getIdentityToken: () => "fake-payload.fake-sig",
      releaseVersion: "1.4.0",
      onReady: (e) => readyEvents.push(e),
      onError: (e) => errorEvents.push(e),
    });

    assert.equal(dom.iframe.src, "https://support.example.com/embed?publishable_key_id=pk_stg_demoerp01");
    assert.equal(dom.attributes.get("sandbox"), SUPPORT_IFRAME_SANDBOX_TOKENS.join(" "));
    assert.ok(!dom.attributes.get("sandbox")?.includes("allow-top-navigation"));
    assert.ok(!dom.attributes.get("sandbox")?.includes("allow-popups"));
    assert.equal(dom.iframe.referrerPolicy, SUPPORT_IFRAME_REFERRER_POLICY);

    dom.triggerLoad();
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(dom.postMessageCalls.length >= 1);
    for (const call of dom.postMessageCalls) {
      assert.equal(call.targetOrigin, "https://support.example.com");
      assert.notEqual(call.targetOrigin, "*");
    }
    assert.deepEqual(dom.postMessageCalls[0].payload, {
      type: "aidev-support:init",
      publishable_key_id: "pk_stg_demoerp01",
      identity_token: "fake-payload.fake-sig",
      release_version: "1.4.0",
    });

    // Wrong origin and wrong source messages are ignored
    dom.fakeWindow.dispatchMessage({
      origin: "https://evil.example.com",
      source: dom.iframe.contentWindow,
      data: { type: "aidev-support:ready", code: "ok" },
    });
    dom.fakeWindow.dispatchMessage({
      origin: "https://support.example.com",
      source: { id: "other-frame" },
      data: { type: "aidev-support:ready", code: "ok" },
    });
    assert.equal(readyEvents.length, 0);

    // Valid event from exact origin & source triggers onReady
    dom.fakeWindow.dispatchMessage({
      origin: "https://support.example.com",
      source: dom.iframe.contentWindow,
      data: { type: "aidev-support:ready", code: "ok" },
    });
    assert.deepEqual(readyEvents, [{ type: "aidev-support:ready", code: "ok" }]);
    assert.equal(errorEvents.length, 0);

    handle.unmount();
    assert.equal(dom.getRemoveCount(), 1);
    assert.equal(dom.winListeners.message?.length ?? 0, 0);
  });

  it("parseSupportHostEvent rejects wildcard, wrong origin/source, and extra fields", () => {
    const src = { id: "iframe" };
    assert.equal(
      parseSupportHostEvent(
        { origin: "https://support.example.com", source: src, data: { type: "aidev-support:ready", code: "ok" } },
        "*",
        src,
      ),
      null,
    );
    assert.equal(
      parseSupportHostEvent(
        { origin: "https://other.example.com", source: src, data: { type: "aidev-support:ready", code: "ok" } },
        "https://support.example.com",
        src,
      ),
      null,
    );
    assert.equal(
      parseSupportHostEvent(
        { origin: "https://support.example.com", source: {}, data: { type: "aidev-support:ready", code: "ok" } },
        "https://support.example.com",
        src,
      ),
      null,
    );
    assert.equal(
      parseSupportHostEvent(
        {
          origin: "https://support.example.com",
          source: src,
          data: { type: "aidev-support:ready", code: "ok", token: "leak" },
        },
        "https://support.example.com",
        src,
      ),
      null,
    );
    assert.deepEqual(
      parseSupportHostEvent(
        { origin: "https://support.example.com", source: src, data: { type: "aidev-support:error", code: "unauthorized" } },
        "https://support.example.com",
        src,
      ),
      { type: "aidev-support:error", code: "unauthorized" },
    );
  });
});
