import { describe, expect, it } from "vitest";
import { failedByAbort } from "../src/turnRoute.js";

describe("a failure a cancellation caused", () => {
  it("is the deadline or a connection cut by the abort, never a failure of the Turn's own", () => {
    expect([
      failedByAbort({ kind: "turnFailed", reason: "modelFailed", detail: "turnDeadline", partialText: "Half" }),
      failedByAbort({ kind: "turnFailed", reason: "modelUnavailable" }),
      failedByAbort({ kind: "turnFailed", reason: "modelFailed", detail: "stalled" }),
      failedByAbort({ kind: "turnFailed", reason: "contextTooLong" }),
      failedByAbort({ kind: "turnFailed", reason: "knowledgeBaseUnavailable" }),
    ]).toEqual([true, true, false, false, false]);
  });
});
