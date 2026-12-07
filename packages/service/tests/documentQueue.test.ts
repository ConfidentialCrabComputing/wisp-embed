import { describe, expect, it } from "vitest";
import { createReadingQueue, ReadingQueueFull } from "../src/documentQueue.js";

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
    const runs = [0, 1, 2].map((index) => queue.run(task(index)));
    gates[0]?.open();
    await Promise.resolve();
    const late = queue.run(task(3));
    for (const each of gates) {
      each.open();
    }
    await Promise.all([...runs, late]);
    expect(highest).toBe(2);
  });

  it("refuses a read when too many already wait", async () => {
    const queue = createReadingQueue(1, 1);
    const blocker = gate();
    const first = queue.run(() => blocker.wait);
    const second = queue.run(async () => undefined);
    await expect(queue.run(async () => undefined)).rejects.toBeInstanceOf(ReadingQueueFull);
    blocker.open();
    await Promise.all([first, second]);
  });
});
