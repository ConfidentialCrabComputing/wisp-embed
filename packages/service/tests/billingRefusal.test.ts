import { describe, expect, it } from "vitest";
import { billingLimit, billingLimitOf } from "../src/billingRefusal.js";

const now = new Date("2026-12-15T10:00:00Z");

function refusal(error: Record<string, unknown>): string {
  return JSON.stringify({ error: { type: "insufficient_quota", message: "No allowance left", ...error } });
}

describe("a billing refusal from wisp-proxy", () => {
  it("is the Organization's monthly limit, retried when billing says the allowance renews", () => {
    expect(billingLimit(refusal({ code: "quota_exhausted", window: "monthly", resetsAt: "2027-01-03T00:00:00.000Z" }), now)).toEqual({ scope: "organizationMonth", retryAt: "2027-01-03T00:00:00.000Z" });
    expect(billingLimit(refusal({ code: "not_entitled", window: "monthly", resetsAt: "2027-01-03T01:00:00+01:00" }), now)).toEqual({ scope: "organizationMonth", retryAt: "2027-01-03T00:00:00.000Z" });
  });

  it("is retried at the start of the next UTC month without a usable reset time", () => {
    expect(billingLimit(refusal({ code: "balance_required" }), now)).toEqual({ scope: "organizationMonth", retryAt: "2027-01-01T00:00:00.000Z" });
    expect(billingLimit(refusal({ code: "quota_exhausted", resetsAt: "soon" }), new Date("2026-03-31T23:59:59Z"))).toEqual({ scope: "organizationMonth", retryAt: "2026-04-01T00:00:00.000Z" });
    expect(billingLimit(refusal({ code: "quota_exhausted", resetsAt: "2026-12-01T00:00:00Z" }), now)).toEqual({ scope: "organizationMonth", retryAt: "2027-01-01T00:00:00.000Z" });
  });

  it("is no limit when billing could not answer, or when the body is not a billing refusal", () => {
    for (const text of [refusal({ code: "billing_unavailable" }), refusal({ code: "plan_limit" }), JSON.stringify({ code: "quota_exhausted" }), "not JSON", ""]) {
      expect(billingLimit(text, now)).toBeUndefined();
    }
  });

  it("reads at most 16 KB of the proxy's body", async () => {
    expect(await billingLimitOf(new Response(refusal({ code: "balance_required" }), { status: 402 }))).toMatchObject({ scope: "organizationMonth" });
    expect(await billingLimitOf(new Response(refusal({ code: "balance_required", padding: "x".repeat(20_000) }), { status: 402 }))).toBeUndefined();
  });
});
