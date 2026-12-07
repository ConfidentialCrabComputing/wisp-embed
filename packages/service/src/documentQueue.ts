export class ReadingQueueFull extends Error {
  constructor() {
    super("Too many documents wait to be read");
    this.name = "ReadingQueueFull";
  }
}

export interface ReadingQueue {
  run: <T>(task: () => Promise<T>) => Promise<T>;
}

export const readingConcurrency = 2;
export const maxWaitingReads = 16;

/*
 * Runs at most a given number of document reads at a time, in arrival
 * order. A finished read hands its permit straight to the next waiting one,
 * so no new read can take it in between. A read that would wait behind too
 * many others is refused at once with ReadingQueueFull, so a burst of
 * uploads cannot pile up children or memory.
 */
export function createReadingQueue(concurrency = readingConcurrency, maxWaiting = maxWaitingReads): ReadingQueue {
  let running = 0;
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
    run: async (task) => {
      if (running < concurrency) {
        running += 1;
      } else if (waiting.length >= maxWaiting) {
        throw new ReadingQueueFull();
      } else {
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
