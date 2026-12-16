import { describe, expect, it } from "vitest";
import { createRunningTurns, runningKey } from "../src/runningTurns.js";

const scope = (endUser: string) => ({ organizationID: "o", assistantID: "a", endUserHash: Buffer.from(endUser), endUserKey: Buffer.alloc(32) });

function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe("the running Turns of an instance", () => {
  it("keys a note by Organization, Assistant, End User and Conversation, and drops it only by its own identity", () => {
    const running = createRunningTurns();
    const key = runningKey(scope("u"), "c");
    expect([key, runningKey(scope("v"), "c") === key]).toEqual([`o/a/${Buffer.from("u").toString("hex")}/c`, false]);
    const note = running.reserve(key, scope("u"), { messageID: "m", creates: true });
    running.drop(key, "another note");
    expect(running.note(key)).toBe(note);
    const replacement = running.reserve(key, scope("u"), { messageID: "m", creates: false });
    running.drop(key, note.noteID);
    expect(running.note(key)).toBe(replacement);
    running.drop(key, replacement.noteID);
    expect(running.note(key)).toBeUndefined();
  });

  it("counts only the same End User's Turns noted before this one", () => {
    const running = createRunningTurns();
    const first = running.reserve(runningKey(scope("u"), "c1"), scope("u"), { messageID: "m1", creates: false });
    running.reserve(runningKey(scope("v"), "c1"), scope("v"), { messageID: "m2", creates: false });
    const second = running.reserve(runningKey(scope("u"), "c2"), scope("u"), { messageID: "m3", creates: false });
    expect([running.runningBefore(first), running.runningBefore(second)]).toEqual([0, 1]);
    running.drop(runningKey(scope("u"), "c1"), first.noteID);
    expect(running.runningBefore(second)).toBe(0);
  });

  it("lets readers share a key, makes a writer wait for them, and lets no reader arriving after a waiting writer go first", async () => {
    const running = createRunningTurns();
    const order: string[] = [];
    const firstRead = gate();
    const reading = running.shared("k", async () => {
      order.push("read 1");
      await firstRead.opened;
    });
    const otherRead = running.shared("k", async () => {
      order.push("read 2");
    });
    const writing = running.exclusive("k", async () => {
      order.push("write");
    });
    const lateRead = running.shared("k", async () => {
      order.push("read 3");
    });
    await otherRead;
    expect(order).toEqual(["read 1", "read 2"]);
    firstRead.open();
    await Promise.all([reading, writing, lateRead]);
    expect(order).toEqual(["read 1", "read 2", "write", "read 3"]);
  });

  it("runs writers one at a time and releases the key after a failure", async () => {
    const running = createRunningTurns();
    const order: string[] = [];
    const held = gate();
    const first = running.exclusive("k", async () => {
      order.push("first");
      await held.opened;
      throw new Error("failed");
    });
    const second = running.exclusive("k", async () => {
      order.push("second");
    });
    expect(order).toEqual(["first"]);
    held.open();
    await expect(first).rejects.toThrow("failed");
    await second;
    expect(order).toEqual(["first", "second"]);
    expect(await running.shared("other", async () => "free")).toBe("free");
  });
  it("forbids a message id on its key for 15 minutes and keeps at most 10,000, dropping the oldest first", () => {
    const running = createRunningTurns();
    const key = runningKey(scope("u"), "c");
    running.forbid(key, "first");
    expect([running.forbidden(key, "first"), running.forbidden(key, "other"), running.forbidden(runningKey(scope("v"), "c"), "first")]).toEqual([true, false, false]);
    for (let index = 0; index < 10_000; index += 1) {
      running.forbid(key, `m${index}`);
    }
    expect([running.forbidden(key, "first"), running.forbidden(key, "m0"), running.forbidden(key, "m9999")]).toEqual([false, true, true]);
    running.forbid(key, "m0");
    running.forbid(key, "last");
    expect([running.forbidden(key, "m0"), running.forbidden(key, "m1"), running.forbidden(key, "last")]).toEqual([true, false, true]);
  });
});
