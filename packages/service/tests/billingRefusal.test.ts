import { describe, expect, it } from "vitest";
import { billingRefusal, billingRefusalOf } from "../src/billingRefusal.js";

function refusal(error: Record<string, unknown>): string {
  return JSON.stringify({ error: { type: "insufficient_quota", message: "No allowance left", ...error } });
}

describe("a billing refusal from wisp-proxy", () => {
  it("is the Organization's monthly limit, with the time billing says the allowance renews", () => {
    expect(billingRefusal(refusal({ code: "quota_exhausted", window: "monthly", resetsAt: "2027-01-03T00:00:00.000Z" }))).toEqual({ resetsAt: "2027-01-03T00:00:00.000Z" });
    expect(billingRefusal(refusal({ code: "not_entitled", window: "monthly", resetsAt: "2027-01-03T01:00:00+01:00" }))).toEqual({ resetsAt: "2027-01-03T00:00:00.000Z" });
  });

  it("has no renewal time when billing gives none or an unreadable one", () => {
    expect(billingRefusal(refusal({ code: "balance_required" }))).toEqual({ resetsAt: undefined });
    expect(billingRefusal(refusal({ code: "quota_exhausted", resetsAt: "soon" }))).toEqual({ resetsAt: undefined });
  });

  it("has no renewal time when the time falls outside the years 1 to 9999 once in UTC, which PostgreSQL could not store", () => {
    expect(billingRefusal(refusal({ code: "quota_exhausted", resetsAt: "0001-01-01T00:00:00+01:00" }))).toEqual({ resetsAt: undefined });
    expect(billingRefusal(refusal({ code: "quota_exhausted", resetsAt: "9999-12-31T23:00:00-05:00" }))).toEqual({ resetsAt: undefined });
    expect(billingRefusal(refusal({ code: "quota_exhausted", resetsAt: "0001-01-01T00:00:00Z" }))).toEqual({ resetsAt: "0001-01-01T00:00:00.000Z" });
  });

  it("is no limit when billing could not answer, or when the body is not wisp-proxy's billing refusal", () => {
    const another = JSON.stringify({ error: { type: "billing_error", code: "quota_exhausted", message: "Out of credits" } });
    const untyped = JSON.stringify({ error: { code: "balance_required" } });
    for (const text of [refusal({ code: "billing_unavailable" }), refusal({ code: "plan_limit" }), another, untyped, JSON.stringify({ code: "quota_exhausted" }), "not JSON", ""]) {
      expect(billingRefusal(text)).toBeUndefined();
    }
  });

  it("reads at most 16 KB of the proxy's body", async () => {
    expect(await billingRefusalOf(new Response(refusal({ code: "balance_required" }), { status: 402 }))).toEqual({ resetsAt: undefined });
    expect(await billingRefusalOf(new Response(refusal({ code: "balance_required", padding: "x".repeat(20_000) }), { status: 402 }))).toBeUndefined();
  });
});
