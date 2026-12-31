import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAutoRefresh } from "./auto-refresh";

function fakeDocument(state: DocumentVisibilityState) {
  const target = new EventTarget();
  return {
    visibilityState: state,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    show(next: DocumentVisibilityState) {
      this.visibilityState = next;
      target.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

describe("startAutoRefresh (P4-07B)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("refreshes on every interval while the tab is visible", () => {
    const refresh = vi.fn();
    startAutoRefresh(refresh, 5_000, fakeDocument("visible") as unknown as Document);
    vi.advanceTimersByTime(4_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_001);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("pauses while hidden and refreshes once when the tab is shown again", () => {
    const refresh = vi.fn();
    const doc = fakeDocument("hidden");
    startAutoRefresh(refresh, 5_000, doc as unknown as Document);
    vi.advanceTimersByTime(20_000);
    expect(refresh).not.toHaveBeenCalled();
    doc.show("visible");
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.show("hidden");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops both the timer and the visibility listener on cleanup", () => {
    const refresh = vi.fn();
    const doc = fakeDocument("visible");
    startAutoRefresh(refresh, 5_000, doc as unknown as Document)();
    vi.advanceTimersByTime(20_000);
    doc.show("visible");
    expect(refresh).not.toHaveBeenCalled();
  });
});
