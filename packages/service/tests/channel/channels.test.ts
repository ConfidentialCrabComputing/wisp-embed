import { lifetimeMs } from "@usewisp/embed-protocol/channelConstants";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChannelTable } from "../../src/channels.js";

const keys = {} as ChannelKeys;

function table(maxChannels: number) {
  const clock = { now: 0 };
  return { clock, table: createChannelTable({ maxChannels, lifetimeMs, now: () => clock.now }) };
}

describe("the channel table", () => {
  it("finds a channel until it is older than LIFETIME", () => {
    const { clock, table: channels } = table(10);
    expect(channels.add("a", keys)).toBe(true);
    clock.now = lifetimeMs;
    expect(channels.find("a")?.keys).toBe(keys);
    clock.now = lifetimeMs + 1;
    expect(channels.find("a")).toBeUndefined();
  });

  it("evicts the oldest channel without an open response when it is full", () => {
    const { table: channels } = table(2);
    channels.add("a", keys);
    channels.add("b", keys);
    const first = channels.find("a");
    if (!first) {
      throw new Error("a is missing");
    }
    const release = channels.hold(first);
    expect(channels.hasRoom()).toBe(true);
    expect(channels.add("c", keys)).toBe(true);
    expect(channels.find("a")).toBe(first);
    expect(channels.find("b")).toBeUndefined();
    expect(channels.find("c")).toBeDefined();
    release();
  });

  it("has no room when every counted channel holds an open response", () => {
    const { table: channels } = table(2);
    channels.add("a", keys);
    channels.add("b", keys);
    const releases = ["a", "b"].map((channelID) => {
      const channel = channels.find(channelID);
      if (!channel) {
        throw new Error(`${channelID} is missing`);
      }
      return channels.hold(channel);
    });
    expect(channels.hasRoom()).toBe(false);
    expect(channels.add("c", keys)).toBe(false);
    releases[0]?.();
    expect(channels.add("c", keys)).toBe(true);
    expect(channels.find("a")).toBeUndefined();
    releases[1]?.();
  });

  it("keeps counting an expired channel while a response to it is open, and drops it after", () => {
    const { clock, table: channels } = table(1);
    channels.add("a", keys);
    const channel = channels.find("a");
    if (!channel) {
      throw new Error("a is missing");
    }
    const releaseFirst = channels.hold(channel);
    const releaseSecond = channels.hold(channel);
    clock.now = lifetimeMs + 1;
    expect(channels.find("a")).toBeUndefined();
    expect(channels.hasRoom()).toBe(false);
    releaseFirst();
    expect(channels.hasRoom()).toBe(false);
    releaseSecond();
    expect(channels.hasRoom()).toBe(true);
    expect(channels.add("b", keys)).toBe(true);
  });

  it("removes expired channels with no open response at once", () => {
    const { clock, table: channels } = table(1);
    channels.add("a", keys);
    clock.now = lifetimeMs + 1;
    expect(channels.hasRoom()).toBe(true);
    expect(channels.add("b", keys)).toBe(true);
    expect(channels.find("b")).toBeDefined();
  });

  it("sweeps an idle table with one timer set for its oldest channel", () => {
    vi.useFakeTimers();
    const { clock, table: channels } = table(10);
    channels.add("a", keys);
    clock.now = 1000;
    channels.add("b", keys);
    expect(vi.getTimerCount()).toBe(1);
    clock.now = lifetimeMs + 1;
    vi.advanceTimersByTime(lifetimeMs + 1);
    expect(vi.getTimerCount()).toBe(1);
    clock.now = lifetimeMs + 1001;
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
    expect(channels.hasRoom()).toBe(true);
  });

  it("forgets every channel and its keys, and clears its timer, once closed", () => {
    vi.useFakeTimers();
    const { table: channels } = table(10);
    channels.add("a", keys);
    channels.add("b", keys);
    const held = channels.find("b");
    if (held) {
      channels.hold(held);
    }
    channels.close();
    expect([vi.getTimerCount(), channels.find("a"), channels.find("b")]).toEqual([0, undefined, undefined]);
    expect([channels.hasRoom(), channels.add("c", keys), channels.find("c"), vi.getTimerCount()]).toEqual([false, false, undefined, 0]);
  });
});

afterEach(() => {
  vi.useRealTimers();
});
