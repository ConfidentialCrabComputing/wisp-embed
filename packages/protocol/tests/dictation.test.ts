import { describe, expect, it } from "vitest";
import { budgetRetryAt, dictationPath, dictationRetrySeconds } from "../src/dictation.js";

describe("dictation in the protocol", () => {
  it("reads a retry time from Retry-After in seconds or as an HTTP date, and refuses anything unusable or over a day", () => {
    const arrivedAt = Date.parse("2026-11-23T10:00:00.400Z");
    expect(dictationRetrySeconds("7", arrivedAt)).toBe(7);
    expect(dictationRetrySeconds("Mon, 23 Nov 2026 10:00:09 GMT", arrivedAt)).toBe(9);
    expect(dictationRetrySeconds("Mon, 23 Nov 2026 09:00:00 GMT", arrivedAt)).toBe(0);
    for (const unusable of [null, "", "soon", "-3", "1.5", "86401", "99999999999999999999", "Fri, 01 Jan 2100 00:00:00 GMT"]) {
      expect(dictationRetrySeconds(unusable, arrivedAt), String(unusable)).toBeUndefined();
    }
    expect(dictationPath("a/b")).toBe("/v1/assistants/a%2Fb/dictations");
  });

  it("takes the reset of a spent allowance from the body, else from Retry-After, else none", () => {
    const arrivedAt = Date.parse("2026-12-21T10:00:00.000Z");
    expect(budgetRetryAt({ retryAt: "2026-12-22T00:00:00Z" }, "60", arrivedAt)).toBe("2026-12-22T00:00:00.000Z");
    expect(budgetRetryAt({ retryAt: "soon" }, "60", arrivedAt)).toBe("2026-12-21T10:01:00.000Z");
    expect(budgetRetryAt(undefined, "Mon, 21 Dec 2026 10:00:09 GMT", arrivedAt)).toBe("2026-12-21T10:00:09.000Z");
    expect(budgetRetryAt({}, null, arrivedAt)).toBeUndefined();
  });
});
