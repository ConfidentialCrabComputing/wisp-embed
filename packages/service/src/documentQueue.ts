export class ReadingQueueFull extends Error {
  constructor() {
    super("Too many documents wait to be read");
    this.name = "ReadingQueueFull";
  }
}

export class TooManyReadsOfEndUser extends Error {
  constructor() {
    super("The End User already has as many documents read as allowed");
    this.name = "TooManyReadsOfEndUser";
  }
}

export interface ReadingQueue {
  run: <T>(endUser: string, task: () => Promise<T>) => Promise<T>;
}

export const readingConcurrency = 2;
export const maxWaitingReads = 16;
export const maxReadsPerEndUser = 2;

/*
 * Runs at most a given number of document reads at a time, in arrival
 * order. A finished read hands its permit straight to the next waiting one,
 * so no new read can take it in between. A read that would wait behind too
 * many others is refused at once with ReadingQueueFull, so a burst of
 * uploads cannot pile up children or memory. An End User has at most two
 * reads running or waiting, counted here until each read ends, so deleting
 * a document or its Conversation during a read frees no place.
 */
export function createReadingQueue(concurrency = readingConcurrency, maxWaiting = maxWaitingReads, perEndUser = maxReadsPerEndUser): ReadingQueue {
  let running = 0;
  const readsOf = new Map<string, number>();
  const leave = (endUser: string) => {
    const left = (readsOf.get(endUser) ?? 1) - 1;
    if (left === 0) {
      readsOf.delete(endUser);
      return;
    }
    readsOf.set(endUser, left);
  };
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) {
      next();
      return;
    }
    running -= 1;
  };
  return {
    run: async (endUser, task) => {
      const reads = readsOf.get(endUser) ?? 0;
      if (reads >= perEndUser) {
        throw new TooManyReadsOfEndUser();
      }
      if (running >= concurrency && waiting.length >= maxWaiting) {
        throw new ReadingQueueFull();
      }
      readsOf.set(endUser, reads + 1);
      try {
        if (running < concurrency) {
          running += 1;
        } else {
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        try {
          return await task();
        } finally {
          release();
        }
      } finally {
        leave(endUser);
      }
    },
  };
}
