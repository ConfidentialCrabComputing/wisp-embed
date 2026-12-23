import { describe, expect, it } from "vitest";
import { ownerOf } from "../src/realtimeOwner.js";

const endUserHash = Buffer.alloc(32, 1);
const scopeOf = (holderHash: Buffer) => ({ organizationID: "o", assistantID: "a", endUserHash, endUserKey: Buffer.alloc(32), browserKeyDigest: null, holderHash, usageGroupHash: null });

describe("the owner of a realtime dictation", () => {
  it("is the holder, so another Browser Key of the End User finds no dictation, while both share the End User's one place", () => {
    const laptop = ownerOf(scopeOf(Buffer.alloc(32, 2)), "d");
    const phone = ownerOf(scopeOf(Buffer.alloc(32, 3)), "d");
    expect(laptop.key).not.toBe(phone.key);
    expect(laptop.place).toBe(phone.place);
    expect(ownerOf(scopeOf(endUserHash), "d").key).toBe(`o/a/${endUserHash.toString("hex")}/d`);
  });
});
