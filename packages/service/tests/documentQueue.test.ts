import { describe, expect, it } from "vitest";
import { createReadingQueue, readingConcurrencyOf, ReadingQueueFull, TooManyReadsOfAssistant, TooManyReadsOfEndUser } from "../src/documentQueue.js";

function gate(): { open: () => void; wait: Promise<void> } {
  const opener: { open?: () => void } = {};
  const wait = new Promise<void>((resolve) => {
    opener.open = resolve;
  });
  return { open: () => opener.open?.(), wait };
}

describe("the document reading queue", () => {
  it("never runs more reads than its limit, even for a read that arrives as a permit is handed over", async () => {
    const queue = createReadingQueue(2, 4);
    let running = 0;
    let highest = 0;
    const gates = Array.from({ length: 4 }, gate);
    const task = (index: number) => async () => {
      running += 1;
      highest = Math.max(highest, running);
      await gates[index]?.wait;
      running -= 1;
    };
    const runs = [0, 1, 2].map((index) => queue.run("acme", `user${index}`, task(index)));
    gates[0]?.open();
    await Promise.resolve();
    const late = queue.run("acme", "user3", task(3));
    for (const each of gates) {
      each.open();
    }
    await Promise.all([...runs, late]);
    expect(highest).toBe(2);
  });

  it("refuses a read when too many already wait", async () => {
    const queue = createReadingQueue(1, 1);
    const blocker = gate();
    const first = queue.run("acme", "a", () => blocker.wait);
    const second = queue.run("acme", "b", async () => undefined);
    await expect(queue.run("acme", "c", async () => undefined)).rejects.toBeInstanceOf(ReadingQueueFull);
    blocker.open();
    await Promise.all([first, second]);
  });

  it("runs one read of an End User at a time, so two blocked reads of one End User do not delay another End User", async () => {
    const queue = createReadingQueue(2, 16, 2);
    const blockers = [gate(), gate()];
    const started: number[] = [];
    const reads = blockers.map((blocker, index) =>
      queue.run("acme", "alice", async () => {
        started.push(index);
        await blocker.wait;
      }),
    );
    await expect(queue.run("acme", "bob", async () => "read")).resolves.toBe("read");
    expect(started).toEqual([0]);
    blockers[0]?.open();
    await reads[0];
    expect(started).toEqual([0, 1]);
    blockers[1]?.open();
    await reads[1];
  });

  it("hands a finished read's permit past a waiting read whose End User already has one running", async () => {
    const queue = createReadingQueue(2, 16, 2);
    const aliceFirstGate = gate();
    const aliceSecondGate = gate();
    const carol = gate();
    const started: string[] = [];
    const read = (name: string, blocker: Promise<void>) => async () => {
      started.push(name);
      await blocker;
    };
    const aliceFirst = queue.run("acme", "alice", read("alice1", aliceFirstGate.wait));
    const carolRead = queue.run("acme", "carol", read("carol", carol.wait));
    const aliceSecond = queue.run("acme", "alice", read("alice2", aliceSecondGate.wait));
    const bobRead = queue.run("acme", "bob", read("bob", Promise.resolve()));
    expect(started).toEqual(["alice1", "carol"]);
    carol.open();
    await Promise.all([carolRead, bobRead]);
    expect(started).toEqual(["alice1", "carol", "bob"]);
    aliceFirstGate.open();
    await aliceFirst;
    expect(started).toEqual(["alice1", "carol", "bob", "alice2"]);
    aliceSecondGate.open();
    await aliceSecond;
  });

  it("refuses a third read of one End User until one of its reads ends, whatever happens to the documents meanwhile", async () => {
    const queue = createReadingQueue(3, 16, 2);
    const blockers = [gate(), gate()];
    const reads = blockers.map((blocker) => queue.run("acme", "alice", () => blocker.wait));
    await expect(queue.run("acme", "alice", async () => undefined)).rejects.toBeInstanceOf(TooManyReadsOfEndUser);
    await expect(queue.run("acme", "bob", async () => "read")).resolves.toBe("read");
    blockers[0]?.open();
    await reads[0];
    const third = queue.run("acme", "alice", async () => "read");
    blockers[1]?.open();
    await reads[1];
    await expect(third).resolves.toBe("read");
  });

  it("refuses a seventh read of one Organization while a read of another Organization still queues", async () => {
    const queue = createReadingQueue(2, 16, 2, 6);
    const blocker = gate();
    const reads = ["alice", "alice", "bob", "bob", "carol", "carol"].map((endUser) => queue.run("acme", endUser, () => blocker.wait));
    await expect(queue.run("acme", "dave", async () => undefined)).rejects.toBeInstanceOf(ReadingQueueFull);
    const other = queue.run("globex", "erin", async () => "read");
    blocker.open();
    await Promise.all(reads);
    await expect(other).resolves.toBe("read");
  });

  it("refuses a read past an Assistant's limit, running or waiting, from any End User, and frees its place when a read ends", async () => {
    const queue = createReadingQueue(1, 16, 2, 6);
    const publicAssistant = { assistantID: "public", limit: 2 };
    const blockers = [gate(), gate()];
    const reads = blockers.map((blocker, index) => queue.run("acme", `key${index}`, () => blocker.wait, publicAssistant));
    await expect(queue.run("acme", "key2", async () => undefined, publicAssistant)).rejects.toBeInstanceOf(TooManyReadsOfAssistant);
    const otherAssistant = queue.run("acme", "key2", async () => "read", { assistantID: "other", limit: 2 });
    const withoutLimit = queue.run("acme", "key3", async () => "read");
    blockers[0]?.open();
    await reads[0];
    const next = queue.run("acme", "key4", async () => "read", publicAssistant);
    blockers[1]?.open();
    await reads[1];
    await expect(Promise.all([otherAssistant, withoutLimit, next])).resolves.toEqual(["read", "read", "read"]);
  });

  it("counts an Assistant's reads started before it had a limit", async () => {
    const queue = createReadingQueue(2, 16, 2, 6);
    const blocker = gate();
    const before = queue.run("acme", "key0", () => blocker.wait, { assistantID: "public", limit: undefined });
    await expect(queue.run("acme", "key1", async () => undefined, { assistantID: "public", limit: 1 })).rejects.toBeInstanceOf(TooManyReadsOfAssistant);
    blocker.open();
    await before;
    await expect(queue.run("acme", "key1", async () => "read", { assistantID: "public", limit: 1 })).resolves.toBe("read");
  });
});

describe("the number of document readers", () => {
  const gibibytes = 1024 ** 3;

  it("takes one reader per CPU but one, while the readers take at most half of the memory, between two and four", () => {
    expect(readingConcurrencyOf(4, 16 * gibibytes)).toBe(3);
    expect(readingConcurrencyOf(8, 4 * gibibytes)).toBe(2);
    expect(readingConcurrencyOf(8, 4.5 * gibibytes)).toBe(3);
    expect(readingConcurrencyOf(32, 256 * gibibytes)).toBe(4);
    expect(readingConcurrencyOf(1, 2 * gibibytes)).toBe(2);
    expect(readingConcurrencyOf(2, 64 * gibibytes)).toBe(2);
  });
});
