import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { DictationResult, DictationSnapshot, DictationStart } from "@usewisp/embed-sdk/dictation";

export interface DictationBinding {
  attach: (client: AssistantClient) => void;
  detach: () => void;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => DictationSnapshot;
  start: (owner: object, options?: DictationStart) => Promise<DictationResult | undefined>;
  stop: () => void;
  cancel: () => void;
  release: (owner: object) => void;
}

export const idleDictation: DictationSnapshot = { state: "idle", level: 0 };

/*
 * Follows the dictation of the current client and remembers which component
 * started the recording under way, so that only that component's unmount
 * cancels it. A start asked for before a client is attached waits for one,
 * unless its component unmounts first.
 */
export function createDictationBinding(): DictationBinding {
  let client: AssistantClient | undefined;
  let owner: object | undefined;
  let unsubscribe: () => void = () => undefined;
  let queued: { owner: object; options?: DictationStart; done: (result: DictationResult | undefined) => void } | undefined;
  const listeners = new Set<() => void>();
  const publish = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const getSnapshot = () => client?.dictation.getSnapshot() ?? idleDictation;
  const start = async (starter: object, options?: DictationStart): Promise<DictationResult | undefined> => {
    if (!client) {
      queued?.done(undefined);
      return new Promise((resolve) => {
        queued = { owner: starter, options, done: resolve };
      });
    }
    const idle = getSnapshot().state === "idle";
    const starting = client.dictation.start(options);
    if (idle && getSnapshot().state !== "idle") {
      owner = starter;
    }
    await starting;
    const snapshot = getSnapshot();
    if (snapshot.state === "idle") {
      return snapshot.result;
    }
    return undefined;
  };
  return {
    attach: (next) => {
      client = next;
      unsubscribe = next.dictation.subscribe(publish);
      publish();
      const waiting = queued;
      queued = undefined;
      if (waiting) {
        void start(waiting.owner, waiting.options).then(waiting.done);
      }
    },
    detach: () => {
      unsubscribe();
      client = undefined;
      owner = undefined;
      publish();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot,
    start,
    stop: () => client?.dictation.stop(),
    cancel: () => client?.dictation.cancel(),
    release: (leaving) => {
      if (queued?.owner === leaving) {
        queued.done(undefined);
        queued = undefined;
      }
      if (owner === leaving && getSnapshot().state !== "idle") {
        client?.dictation.cancel();
      }
      if (owner === leaving) {
        owner = undefined;
      }
    },
  };
}
