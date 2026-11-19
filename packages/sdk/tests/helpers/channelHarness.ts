import { afterEach, expect, vi } from "vitest";
import { createChannel } from "../../src/channel.js";
import type { Channel, ChannelOptions, ChannelRequest } from "../../src/channel.js";
import type { ChannelFailure } from "../../src/channelFailure.js";
import { fakeEnclave } from "./fakeEnclave.js";
import type { FakeEnclave } from "./fakeEnclave.js";

const opened: Channel[] = [];

afterEach(() => {
  for (const channel of opened.splice(0)) {
    channel.close();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

export const serviceURL = "http://127.0.0.1:8787";

function wallClock(start = 1_700_000_000_000) {
  const clock = { value: start, now: () => clock.value };
  return clock;
}

export function channelFor(enclave: FakeEnclave, options: Partial<ChannelOptions> = {}): Channel {
  const channel = createChannel({ serviceURL, verification: "off", fetch: enclave.fetch, ...options });
  opened.push(channel);
  return channel;
}

export function setup(options: Partial<ChannelOptions> = {}) {
  const enclave = fakeEnclave();
  const clock = wallClock();
  return { enclave, clock, channel: channelFor(enclave, { now: clock.now, ...options }) };
}

export function call(method: string, path = "/v1/items", rest: Partial<ChannelRequest> = {}): ChannelRequest {
  return { method, path, headers: {}, ...rest };
}

export async function echoed(answer: Response | ChannelFailure): Promise<{ method: string; path: string; headers: Record<string, string>; body: string }> {
  if (!(answer instanceof Response)) {
    throw new Error(`expected a response, got ${answer.failure}`);
  }
  return (await answer.json()) as { method: string; path: string; headers: Record<string, string>; body: string };
}

export function fakeTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

export async function until(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000, interval: 1 });
}

export function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  return { opened, open: () => open() };
}
