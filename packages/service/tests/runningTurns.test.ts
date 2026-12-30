import { describe, expect, it, vi } from "vitest";
import { createRunningTurns, runningKey } from "../src/runningTurns.js";

const scope = (endUser: string, holder = endUser) => ({ organizationID: "o", assistantID: "a", endUserHash: Buffer.from(endUser), endUserKey: Buffer.alloc(32), browserKeyDigest: null, holderHash: Buffer.from(holder) });

function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe("the running Turns of an instance", () => {
  it("keys a note by Organization, Assistant, End User, holder and Conversation, and drops it only by its own identity", () => {
    const running = createRunningTurns();
    const key = runningKey(scope("u"), "c");
    expect([key, runningKey(scope("v"), "c") === key]).toEqual([`o/a/${Buffer.from("u").toString("hex")}/${Buffer.from("u").toString("hex")}/c`, false]);
    const note = running.reserve(key, scope("u"), { messageID: "m", creates: true, documentIDs: [] });
    running.drop(key, "another note");
    expect(running.note(key)).toBe(note);
    const replacement = running.reserve(key, scope("u"), { messageID: "m", creates: false, documentIDs: [] });
    running.drop(key, note.noteID);
    expect(running.note(key)).toBe(replacement);
    running.drop(key, replacement.noteID);
    expect(running.note(key)).toBeUndefined();
  });

  it("counts only the same End User's Turns noted before this one", () => {
    const running = createRunningTurns();
    const first = running.reserve(runningKey(scope("u"), "c1"), scope("u"), { messageID: "m1", creates: false, documentIDs: [] });
    running.reserve(runningKey(scope("v"), "c1"), scope("v"), { messageID: "m2", creates: false, documentIDs: [] });
    const second = running.reserve(runningKey(scope("u"), "c2"), scope("u"), { messageID: "m3", creates: false, documentIDs: [] });
    expect([running.runningBefore(first).endUser, running.runningBefore(second).endUser]).toEqual([0, 1]);
    running.drop(runningKey(scope("u"), "c1"), first.noteID);
    expect(running.runningBefore(second).endUser).toBe(0);
  });

  it("names the documents of an End User's admitted running messages with their Conversation, until each is dropped", () => {
    const running = createRunningTurns();
    const first = running.reserve(runningKey(scope("u"), "c1"), scope("u"), { messageID: "m1", creates: false, documentIDs: ["d1", "d2"] });
    first.admittedTurnID = "t1";
    running.reserve(runningKey(scope("u"), "c2"), scope("u"), { messageID: "m2", creates: false, documentIDs: ["d3"] }).admittedTurnID = "t2";
    running.reserve(runningKey(scope("u"), "c3"), scope("u"), { messageID: "m3", creates: false, documentIDs: ["d5"] });
    running.reserve(runningKey(scope("v"), "c1"), scope("v"), { messageID: "m4", creates: false, documentIDs: ["d4"] }).admittedTurnID = "t4";
    expect(running.documentsRunning(scope("u"))).toEqual([
      { conversationID: "c1", documentID: "d1" },
      { conversationID: "c1", documentID: "d2" },
      { conversationID: "c2", documentID: "d3" },
    ]);
    expect(running.documentsRunning(scope("v"))).toEqual([{ conversationID: "c1", documentID: "d4" }]);
    running.drop(runningKey(scope("u"), "c1"), first.noteID);
    expect(running.documentsRunning(scope("u"))).toEqual([{ conversationID: "c2", documentID: "d3" }]);
  });

  it("keys the Turns of two Browser Keys of one End User apart, and counts them as that End User's", () => {
    const running = createRunningTurns();
    const laptop = scope("u", "laptop");
    const phone = scope("u", "phone");
    expect(runningKey(laptop, "c")).not.toBe(runningKey(phone, "c"));
    const first = running.reserve(runningKey(laptop, "c1"), laptop, { messageID: "m1", creates: false, documentIDs: [] });
    const second = running.reserve(runningKey(phone, "c2"), phone, { messageID: "m2", creates: false, documentIDs: [] });
    expect([running.runningBefore(first).endUser, running.runningBefore(second).endUser]).toEqual([0, 1]);
    running.forbid(runningKey(laptop, "c1"), "m9");
    expect([running.forbidden(runningKey(laptop, "c1"), "m9"), running.forbidden(runningKey(phone, "c1"), "m9")]).toEqual([true, false]);
  });

  it("counts on an Assistant only the Turns of every End User that were admitted, not the ones that wait for admission", () => {
    const running = createRunningTurns();
    const first = running.reserve(runningKey(scope("u"), "c1"), scope("u"), { messageID: "m1", creates: false, documentIDs: [] });
    const other = { ...scope("v"), assistantID: "another" };
    running.reserve(runningKey(other, "c1"), other, { messageID: "m2", creates: false, documentIDs: [] }).admittedTurnID = "other-turn";
    const second = running.reserve(runningKey(scope("v"), "c1"), scope("v"), { messageID: "m3", creates: false, documentIDs: [] });
    expect([running.runningBefore(first), running.runningBefore(second), running.runningOn(scope("u").organizationID, scope("u").assistantID)]).toEqual([{ endUser: 0, assistantTurnIDs: [] }, { endUser: 0, assistantTurnIDs: [] }, 0]);
    first.admittedTurnID = "first-turn";
    second.admittedTurnID = "second-turn";
    expect([running.runningBefore(first), running.runningBefore(second)]).toEqual([{ endUser: 0, assistantTurnIDs: ["second-turn"] }, { endUser: 0, assistantTurnIDs: ["first-turn"] }]);
    expect([running.runningOn(scope("u").organizationID, scope("u").assistantID), running.runningOn(other.organizationID, "another")]).toEqual([2, 1]);
    running.drop(runningKey(scope("u"), "c1"), first.noteID);
    expect(running.runningBefore(second)).toEqual({ endUser: 0, assistantTurnIDs: [] });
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
  it("forbids a message id on its key and keeps at most 100 per End User, dropping the oldest first", () => {
    const running = createRunningTurns();
    const key = runningKey(scope("u"), "c");
    const other = runningKey(scope("v"), "c");
    running.forbid(other, "theirs");
    running.forbid(key, "first");
    expect([running.forbidden(key, "first"), running.forbidden(key, "other"), running.forbidden(other, "first")]).toEqual([true, false, false]);
    for (let index = 0; index < 100; index += 1) {
      running.forbid(key, `m${index}`);
    }
    expect([running.forbidden(key, "first"), running.forbidden(key, "m0"), running.forbidden(key, "m99"), running.forbidden(other, "theirs")]).toEqual([false, true, true, true]);
    running.forbid(key, "m0");
    running.forbid(key, "last");
    expect([running.forbidden(key, "m0"), running.forbidden(key, "m1"), running.forbidden(key, "last")]).toEqual([true, false, true]);
  });

  it("keeps undone message ids apart from forbidden ones, so 100 undone ids push out no forbidden id", () => {
    const running = createRunningTurns();
    const key = runningKey(scope("u"), "c");
    running.forbid(key, "stopped");
    for (let index = 0; index < 101; index += 1) {
      running.undone(key, `u${index}`);
    }
    expect([running.forbidden(key, "stopped"), running.wasUndone(key, "stopped"), running.wasUndone(key, "u0"), running.wasUndone(key, "u100"), running.forbidden(key, "u100")]).toEqual([true, false, false, true, false]);
  });

  it("keeps at most 100 forbidden message ids per End User across their Browser Keys", () => {
    const running = createRunningTurns();
    const first = runningKey(scope("u", "key-0"), "c");
    running.forbid(first, "m");
    for (let index = 1; index <= 100; index += 1) {
      running.forbid(runningKey(scope("u", `key-${index}`), "c"), "m");
    }
    expect([running.forbidden(first, "m"), running.forbidden(runningKey(scope("u", "key-100"), "c"), "m")]).toEqual([false, true]);
  });

  it("keeps the oldest forbidden message id when a forbidden one comes again on a full End User", () => {
    const running = createRunningTurns();
    const key = runningKey(scope("u"), "c");
    for (let index = 0; index < 100; index += 1) {
      running.forbid(key, `n${index}`);
    }
    running.forbid(key, "n50");
    expect([running.forbidden(key, "n0"), running.forbidden(key, "n50")]).toEqual([true, true]);
  });

  it("forgets the forbidden message ids of an End User 15 minutes after the last one", () => {
    vi.useFakeTimers();
    try {
      const running = createRunningTurns();
      const key = runningKey(scope("u"), "c");
      running.forbid(key, "early");
      vi.advanceTimersByTime(15 * 60 * 1000 + 1);
      expect(running.forbidden(key, "early")).toBe(false);
      running.forbid(runningKey(scope("v"), "c"), "later");
      running.forbid(key, "again");
      expect([running.forbidden(key, "again"), running.forbidden(runningKey(scope("v"), "c"), "later")]).toEqual([true, true]);
    } finally {
      vi.useRealTimers();
    }
  });
});
