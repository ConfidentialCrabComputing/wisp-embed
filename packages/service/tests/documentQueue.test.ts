import { describe, expect, it } from "vitest";
import { createReadingQueue, ReadingQueueFull, TooManyReadsOfEndUser } from "../src/documentQueue.js";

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
    const runs = [0, 1, 2].map((index) => queue.run(`user${index}`, task(index)));
    gates[0]?.open();
    await Promise.resolve();
    const late = queue.run("user3", task(3));
    for (const each of gates) {
      each.open();
    }
    await Promise.all([...runs, late]);
    expect(highest).toBe(2);
  });

  it("refuses a read when too many already wait", async () => {
    const queue = createReadingQueue(1, 1);
    const blocker = gate();
    const first = queue.run("a", () => blocker.wait);
    const second = queue.run("b", async () => undefined);
    await expect(queue.run("c", async () => undefined)).rejects.toBeInstanceOf(ReadingQueueFull);
    blocker.open();
    await Promise.all([first, second]);
  });

  it("refuses a third read of one End User until one of its reads ends, whatever happens to the documents meanwhile", async () => {
    const queue = createReadingQueue(3, 16, 2);
    const blockers = [gate(), gate()];
    const reads = blockers.map((blocker) => queue.run("alice", () => blocker.wait));
    await expect(queue.run("alice", async () => undefined)).rejects.toBeInstanceOf(TooManyReadsOfEndUser);
    await expect(queue.run("bob", async () => "read")).resolves.toBe("read");
    blockers[0]?.open();
    await reads[0];
    await expect(queue.run("alice", async () => "read")).resolves.toBe("read");
    blockers[1]?.open();
    await reads[1];
  });
});
