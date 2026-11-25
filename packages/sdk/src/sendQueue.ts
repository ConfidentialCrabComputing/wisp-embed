export interface Queue {
  tail?: Promise<unknown>;
}

function settledOrStopped(previous: Promise<unknown>, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    stopped.addEventListener("abort", () => resolve(), { once: true });
    void previous.then(() => resolve());
    if (stopped.aborted) {
      resolve();
    }
  });
}

/*
 * Runs one job at a time per Conversation of a client: a message sent, a
 * Contextual Update stored, or a stale tool round closed, while an earlier
 * job is still running waits for it. Its place is taken at once, before the
 * call returns. An abort or close() ends the wait; later jobs still wait for
 * every earlier one.
 */
export function inConversationOrder<T>(queue: Queue, stopped: AbortSignal, job: () => Promise<T>): Promise<T> {
  const previous = queue.tail;
  let current: Promise<T>;
  if (previous) {
    current = settledOrStopped(previous, stopped).then(job);
  } else {
    current = job();
  }
  const tail = Promise.allSettled([previous, current]);
  queue.tail = tail;
  void tail.then(() => {
    if (queue.tail === tail) {
      queue.tail = undefined;
    }
  });
  return current;
}
