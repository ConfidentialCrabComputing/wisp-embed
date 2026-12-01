import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { createReplayWindow } from "./replayWindow.js";
import type { ReplayWindow } from "./replayWindow.js";

export interface Channel {
  keys: ChannelKeys;
  createdAt: number;
  window: ReplayWindow;
  openResponses: number;
}

export interface ChannelTable {
  hasRoom: () => boolean;
  add: (channelID: string, keys: ChannelKeys) => boolean;
  find: (channelID: string) => Channel | undefined;
  hold: (channel: Channel) => () => void;
  close: () => void;
}

export interface ChannelTableOptions {
  maxChannels: number;
  lifetimeMs: number;
  now: () => number;
}

/*
 * Live channels sit in one Map in creation order, so the expired ones are
 * always at its front and a sweep stops at the first live one. A channel that
 * expires or is evicted takes no new request; while responses to it are still
 * open it moves to retiring, keeping its keys and its place in the count,
 * and it is dropped when the last of them ends. Eviction takes the oldest
 * channel with no open response; when every counted channel has one, there is
 * no room. One timer, set for the oldest live channel, sweeps an idle table.
 */
export function createChannelTable(options: ChannelTableOptions): ChannelTable {
  const live = new Map<string, Channel>();
  const retiring = new Set<Channel>();
  const retire = (channelID: string, channel: Channel) => {
    live.delete(channelID);
    if (channel.openResponses > 0) {
      retiring.add(channel);
    }
  };
  const sweep = () => {
    for (const [channelID, channel] of live) {
      if (options.now() - channel.createdAt <= options.lifetimeMs) {
        return;
      }
      retire(channelID, channel);
    }
  };
  const evictable = (): string | undefined => {
    for (const [channelID, channel] of live) {
      if (channel.openResponses === 0) {
        return channelID;
      }
    }
    return undefined;
  };
  const full = () => live.size + retiring.size >= options.maxChannels;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const schedule = () => {
    const oldest = live.values().next().value;
    if (timer !== undefined || !oldest) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      sweep();
      schedule();
    }, Math.max(0, oldest.createdAt + options.lifetimeMs - options.now() + 1));
    timer.unref();
  };
  return {
    hasRoom: () => {
      sweep();
      return !closed && (!full() || evictable() !== undefined);
    },
    add: (channelID, keys) => {
      sweep();
      if (closed) {
        return false;
      }
      if (full()) {
        const oldest = evictable();
        if (oldest === undefined) {
          return false;
        }
        live.delete(oldest);
      }
      live.set(channelID, { keys, createdAt: options.now(), window: createReplayWindow(), openResponses: 0 });
      schedule();
      return true;
    },
    find: (channelID) => {
      sweep();
      return live.get(channelID);
    },
    hold: (channel) => {
      channel.openResponses += 1;
      return () => {
        channel.openResponses -= 1;
        if (channel.openResponses === 0) {
          retiring.delete(channel);
        }
      };
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      live.clear();
      retiring.clear();
    },
  };
}
