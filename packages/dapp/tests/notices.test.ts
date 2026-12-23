import { afterEach, describe, expect, it, vi } from "vitest";
import { errorMessage } from "../src/errorMessage.js";
import { isWaiting, limitNotice } from "../src/limitNotice.js";
import { readSavedWallet, saveWallet } from "../src/savedWallet.js";

describe("limitNotice", () => {
  it("names the shared budget and when to ask again", () => {
    expect(limitNotice("assistantDay", "2026-12-22T00:00:00.000Z")).toBe(`This site's assistant used its shared budget for today. You can ask again at ${new Date("2026-12-22T00:00:00.000Z").toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}.`);
    expect(limitNotice("organizationMonth", undefined)).toBe("This site used its budget for this month.");
    expect(limitNotice(undefined, "later")).toBe("This assistant cannot answer for now.");
    expect(limitNotice("endUserDay", undefined)).toBe("This wallet's browser used its budget for today.");
  });

  it("waits only until retryAt", () => {
    expect(isWaiting("2026-12-22T00:00:00.000Z", Date.parse("2026-12-21T23:59:59Z"))).toBe(true);
    expect(isWaiting("2026-12-22T00:00:00.000Z", Date.parse("2026-12-22T00:00:01Z"))).toBe(false);
    expect(isWaiting(undefined, 0)).toBe(false);
  });
});

describe("the saved wallet", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lives in sessionStorage", () => {
    saveWallet("demo:0x1");
    expect(readSavedWallet()).toBe("demo:0x1");
    saveWallet(undefined);
    expect(readSavedWallet()).toBeUndefined();
  });

  it("resets without failing when sessionStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readSavedWallet()).toBeUndefined();
    expect(() => saveWallet("browser")).not.toThrow();
  });
});

describe("errorMessage", () => {
  it("reads an Error or any value", () => {
    expect(errorMessage(new Error("refused"))).toBe("refused");
    expect(errorMessage(4001)).toBe("4001");
    expect(errorMessage({ code: 4001, message: "User rejected the request." })).toBe("User rejected the request.");
    expect(errorMessage({ code: 4001 })).toBe("[object Object]");
  });
});
