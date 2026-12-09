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
  run: <T>(organizationID: string, endUser: string, task: () => Promise<T>) => Promise<T>;
}

export const readingConcurrency = 2;
export const maxWaitingReads = 16;
export const maxReadsPerEndUser = 2;
export const maxReadsPerOrganization = 6;

/*
 * Runs at most a given number of document reads at a time, and at most one
 * read of an End User at a time, so one End User cannot hold every reader. A
 * finished read hands its permit straight to the first waiting read whose End
 * User has nothing running, so no new read can take it in between. A read that
 * would wait behind too many others is refused at once with ReadingQueueFull,
 * so a burst of uploads cannot pile up children or memory. An End User has at
 * most two reads running or waiting, counted here until each read ends, so
 * deleting a document or its Conversation during a read frees no place. An
 * Organization has at most six reads running or waiting, counted the same way,
 * so the End Users of one Organization cannot take every place from the others.
 * ponytail: a fixed share per Organization; switch to round-robin across
 * Organizations if it proves too coarse.
 */
export function createReadingQueue(concurrency = readingConcurrency, maxWaiting = maxWaitingReads, perEndUser = maxReadsPerEndUser, perOrganization = maxReadsPerOrganization): ReadingQueue {
  const runningOf = new Set<string>();
  const readsOf = new Map<string, number>();
  const readsOfOrganization = new Map<string, number>();
  const leave = (counts: Map<string, number>, key: string) => {
    const left = (counts.get(key) ?? 1) - 1;
    if (left === 0) {
      counts.delete(key);
      return;
    }
    counts.set(key, left);
  };
  const waiting: { endUser: string; start: () => void }[] = [];
  const canStart = (endUser: string) => runningOf.size < concurrency && !runningOf.has(endUser);
  const release = (endUser: string) => {
    runningOf.delete(endUser);
    const index = waiting.findIndex((read) => canStart(read.endUser));
    if (index === -1) {
      return;
    }
    const [next] = waiting.splice(index, 1);
    if (next) {
      runningOf.add(next.endUser);
      next.start();
    }
  };
  return {
    run: async (organizationID, endUser, task) => {
      const reads = readsOf.get(endUser) ?? 0;
      if (reads >= perEndUser) {
        throw new TooManyReadsOfEndUser();
      }
      const organizationReads = readsOfOrganization.get(organizationID) ?? 0;
      const startsNow = canStart(endUser);
      if (organizationReads >= perOrganization || (!startsNow && waiting.length >= maxWaiting)) {
        throw new ReadingQueueFull();
      }
      readsOf.set(endUser, reads + 1);
      readsOfOrganization.set(organizationID, organizationReads + 1);
      try {
        if (startsNow) {
          runningOf.add(endUser);
        } else {
          await new Promise<void>((start) => waiting.push({ endUser, start }));
        }
        try {
          return await task();
        } finally {
          release(endUser);
        }
      } finally {
        leave(readsOf, endUser);
        leave(readsOfOrganization, organizationID);
      }
    },
  };
}
