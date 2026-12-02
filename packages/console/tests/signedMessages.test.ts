import { describe, expect, it } from "vitest";
import {
  recoveryKeyLocked,
  signedFailureMessage,
  uncertainResult,
} from "../src/signedMessages.js";

describe("the messages of the signed requests", () => {
  it("explains a known refusal, names an unknown one, and says when the result is unknown", () => {
    expect(
      signedFailureMessage({
        kind: "refused",
        httpStatus: 403,
        error: "recoveryKeyLocked",
      }),
    ).toBe(recoveryKeyLocked);
    expect(
      signedFailureMessage({
        kind: "refused",
        httpStatus: 0,
        error: "noRoute",
      }),
    ).toBe("The service refused the request (noRoute).");
    expect(signedFailureMessage({ kind: "unknown" })).toBe(uncertainResult);
  });
});
