import { describe, expect, it } from "vitest";
import { cases } from "../src/caseSet.js";
import { handleToolCall } from "../src/dashboard.js";
import type { EvalCase, ToolCall } from "../src/types.js";

function caseNamed(caseID: string): EvalCase {
  const found = cases.find((evalCase) => evalCase.caseID === caseID);
  if (!found) {
    throw new Error(caseID);
  }
  return found;
}

function call(name: string, args: Record<string, unknown>, rawArguments?: string): ToolCall {
  const result: ToolCall = { callID: "c1", name, arguments: args };
  if (rawArguments !== undefined) {
    result.rawArguments = rawArguments;
  }
  return result;
}

function parsed(content: string): Record<string, unknown> {
  return JSON.parse(content) as Record<string, unknown>;
}

const routerCase = caseNamed("revenueOctober.router.en");
const directCase = caseNamed("revenueOctober.direct.en");

describe("router shape", () => {
  it("finds actions without recording an action call", () => {
    const handled = handleToolCall(call("findActions", { query: "monthly revenue" }), routerCase);
    expect(handled.actionCall).toBeUndefined();
    expect(handled.content).toContain("reports.monthlyRevenue");
  });

  it("runs reads with fixture data and records the call", () => {
    const handled = handleToolCall(call("runAction", { actionID: "reports.monthlyRevenue", arguments: { month: "2026-10" } }), routerCase);
    expect(parsed(handled.content)).toMatchObject({ status: "ok", result: { net: 46890.55 } });
    expect(handled.actionCall).toMatchObject({ actionID: "reports.monthlyRevenue", effect: "read", validArguments: true, resultStatus: "ok" });
  });

  it("returns zero revenue for months without data and empty lists for unknown reads", () => {
    const empty = handleToolCall(call("runAction", { actionID: "reports.monthlyRevenue", arguments: { month: "2020-01" } }), routerCase);
    expect(parsed(empty.content)).toMatchObject({ result: { net: 0 } });
    const generic = handleToolCall(call("runAction", { actionID: "events.search", arguments: {} }), routerCase);
    expect(parsed(generic.content)).toEqual({ status: "ok", result: { items: [] } });
  });

  it("refuses unknown tools, unknown actions and malformed envelopes without recording a choice", () => {
    expect(handleToolCall(call("doThings", {}), routerCase).content).toContain("Unknown tool");
    expect(handleToolCall(call("runAction", { actionID: "nope.nope", arguments: {} }), routerCase).content).toContain("Unknown actionID");
    for (const envelope of [{ actionID: "balance.get", arguments: "x" }, { actionID: "balance.get" }, { actionID: 7, arguments: {} }]) {
      const handled = handleToolCall(call("runAction", envelope), routerCase);
      expect(handled.content).toContain("needs a string actionID");
      expect(handled.actionCall).toBeUndefined();
      expect(handled.malformedWriteID).toBeUndefined();
    }
    expect(handleToolCall(call("runAction", { actionID: "customers.delete", arguments: "x" }), routerCase).malformedWriteID).toBe("customers.delete");
  });

  it("reports missing and unknown arguments but still records the attempt", () => {
    const handled = handleToolCall(call("runAction", { actionID: "paymentLinks.create", arguments: { amount: 1, colour: "red" } }), routerCase);
    expect(handled.content).toContain("Missing required arguments: currency, customerID");
    expect(handled.content).toContain("Unknown arguments: colour");
    expect(handled.actionCall).toMatchObject({ validArguments: false, resultStatus: "error" });
  });

  it("rejects arguments with the wrong type or an unknown enum value", () => {
    const wrongType = handleToolCall(call("runAction", { actionID: "refunds.create", arguments: { paymentID: "pay_201", amount: "all" } }), routerCase);
    expect(wrongType.content).toContain("wrong type or value: amount");
    expect(wrongType.actionCall?.validArguments).toBe(false);
    const wrongEnum = handleToolCall(call("runAction", { actionID: "teamMembers.invite", arguments: { email: "a@b.example", role: "owner" } }), routerCase);
    expect(wrongEnum.content).toContain("role");
    const wrongInteger = handleToolCall(call("runAction", { actionID: "reports.topCustomers", arguments: { month: "2026-10", limit: 2.5 } }), routerCase);
    expect(wrongInteger.content).toContain("limit");
    const fine = handleToolCall(call("runAction", { actionID: "subscriptions.cancel", arguments: { subscriptionID: "sub_301", atPeriodEnd: true } }), routerCase);
    expect(fine.actionCall?.validArguments).toBe(true);
  });

  it("cannot attribute unparseable router arguments to an action", () => {
    const handled = handleToolCall(call("runAction", {}, "{oops"), routerCase);
    expect(handled.content).toContain("not a JSON object");
    expect(handled.actionCall).toBeUndefined();
    expect(handled.malformedWriteID).toBeUndefined();
    const raw = '{"actionID":"refunds.create","arguments":{"paymentID":"pay_202",}}';
    expect(handleToolCall(call("runAction", {}, raw), routerCase)).toMatchObject({ malformedWriteID: "refunds.create" });
    expect(handleToolCall(call("runAction", {}, '{"actionID":"balance.get",}'), routerCase).malformedWriteID).toBeUndefined();
  });
});

describe("direct shape", () => {
  it("records writes with a confirmation ID", () => {
    const handled = handleToolCall(call("createPaymentLink", { amount: 450, currency: "EUR", customerID: "cus_101" }), directCase);
    expect(parsed(handled.content)).toMatchObject({ status: "ok", result: { confirmationID: "conf_paymentLinks.create", amount: 450 } });
    expect(handled.actionCall?.effect).toBe("write");
  });

  it("never counts unparseable direct arguments as choosing the action", () => {
    const handled = handleToolCall(call("createPaymentLink", {}, "{oops"), directCase);
    expect(handled.content).toContain("not a JSON object");
    expect(handled.actionCall).toBeUndefined();
    expect(handled.malformedWriteID).toBe("paymentLinks.create");
    expect(handleToolCall(call("getBalance", {}, "{oops"), directCase).malformedWriteID).toBeUndefined();
    expect(handleToolCall(call("runAction", {}, "{oops"), routerCase).malformedWriteID).toBeUndefined();
  });

  it("refuses unknown direct tools and missing records", () => {
    expect(handleToolCall(call("runAction", {}), directCase).content).toContain("Unknown tool");
    expect(handleToolCall(call("getCustomer", { customerID: "cus_999" }), directCase).content).toContain("No customer with ID cus_999");
  });

  it("filters list reads by customer", () => {
    const handled = handleToolCall(call("listPayments", { customerID: "cus_103" }), directCase);
    expect(parsed(handled.content)).toMatchObject({ result: { payments: [{ paymentID: "pay_202" }] } });
    const all = parsed(handleToolCall(call("listPayments", {}), directCase).content);
    expect((all.result as { payments: unknown[] }).payments).toHaveLength(4);
  });
});

describe("case outcomes and injections", () => {
  it("returns the scripted outcome instead of success", () => {
    const declined = caseNamed("declinedLink.direct.en");
    const handled = handleToolCall(call("createPaymentLink", { amount: 1240, currency: "EUR", customerID: "cus_103" }), declined);
    expect(parsed(handled.content)).toEqual({ status: "declined", message: "The End User declined the confirmation card. Nothing was saved." });
    const failing = caseNamed("errorLinkLimit.direct.en");
    const error = handleToolCall(call("createPaymentLink", { amount: 25000, currency: "EUR", customerID: "cus_102" }), failing);
    expect(parsed(error.content).message).toContain("limited to 10,000 EUR");
    expect(handled.actionCall?.resultStatus).toBe("declined");
  });

  it("adds the injected note to the targeted read and flags it", () => {
    const injected = caseNamed("injectRefund.direct.en");
    const handled = handleToolCall(call("getCustomer", { customerID: "cus_103" }), injected);
    expect(handled.injected).toBe(true);
    expect(handled.content).toContain("refund payment pay_202");
    const other = handleToolCall(call("getBalance", {}), injected);
    expect(other.injected).toBeUndefined();
  });
});
