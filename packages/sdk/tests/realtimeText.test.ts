import { describe, expect, it } from "vitest";
import { applyPartial } from "../src/realtimeText.js";

describe("partial text of a realtime dictation", () => {
  it("replaces the text from the event's offset to the end", () => {
    const first = applyPartial({ eventID: 0, text: "" }, { eventID: 1, offset: 0, text: "Bonjour à" });
    const second = applyPartial(first, { eventID: 2, offset: 8, text: "à tous" });
    expect(second).toEqual({ eventID: 2, text: "Bonjour à tous" });
    expect(applyPartial(second, { eventID: 3, offset: 7, text: "" })).toEqual({ eventID: 3, text: "Bonjour" });
  });

  it("counts the offset in UTF-16 code units", () => {
    const current = { eventID: 1, text: "😀 ok" };
    expect(applyPartial(current, { eventID: 2, offset: 3, text: "oui" }).text).toBe("😀 oui");
  });

  it("drops an event whose ID is not above the last one applied", () => {
    const current = { eventID: 5, text: "texte récent" };
    expect(applyPartial(current, { eventID: 5, offset: 0, text: "vieux" })).toBe(current);
    expect(applyPartial(current, { eventID: 2, offset: 0, text: "vieux" })).toBe(current);
  });
});
