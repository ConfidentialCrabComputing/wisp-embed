import { describe, expect, it } from "vitest";
import { statusOf } from "../src/conversationStatus.js";

describe("statusOf", () => {
  it("shows the failure of the token source over a limit or an unavailable service, but not over a failed verification", () => {
    const base = { session: false, loading: false, tokenSourceFailure: "signedOut" };
    expect(statusOf({ ...base, client: { state: "limit", retryAt: "2026-12-24T00:00:00.000Z" } })).toEqual({ status: "error", message: "signedOut" });
    expect(statusOf({ ...base, client: { state: "unavailable" } })).toEqual({ status: "error", message: "signedOut" });
    expect(statusOf({ ...base, loading: true })).toEqual({ status: "error", message: "signedOut" });
    expect(statusOf({ ...base, client: { state: "attestationFailed" } })).toEqual({ status: "attestation_failed", retryAt: undefined });
  });
});
