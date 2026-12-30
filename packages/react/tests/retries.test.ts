import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maxBackoffMs, pause } from "../src/retries.js";

describe("pause", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves at once and starts no timer when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const pending = pause(maxBackoffMs, controller.signal);
    expect(vi.getTimerCount()).toBe(0);
    await expect(pending).resolves.toBeUndefined();
  });

  it("resolves and clears its timer when the signal aborts during the wait", async () => {
    const controller = new AbortController();
    const pending = pause(maxBackoffMs, controller.signal);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(pending).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves when its time passes, and leaves no abort listener on the signal", async () => {
    const signal = new AbortController().signal;
    const added = vi.spyOn(signal, "addEventListener");
    const removed = vi.spyOn(signal, "removeEventListener");
    let resolved = false;
    void pause(2_000, signal).then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
    expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
  });
});
