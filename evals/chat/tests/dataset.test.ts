import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { actionByID, actionByToolName, catalog, findActions, toolsFor } from "../src/catalog.js";
import { cases, selectCases, templates } from "../src/caseSet.js";
import { detectLanguage } from "../src/language.js";
import { promptHashes, systemPrompt } from "../src/prompts.js";

const dataDirectory = path.join(import.meta.dirname, "..", "data");

describe("catalog", () => {
  it("has 150 unique actions and 25 direct tools", () => {
    expect(catalog).toHaveLength(150);
    expect(new Set(catalog.map((action) => action.actionID)).size).toBe(150);
    expect(toolsFor("direct")).toHaveLength(25);
    expect(toolsFor("router").map((tool) => tool.name)).toEqual(["findActions", "runAction"]);
  });

  it("uses articles and ID fields in generated actions", () => {
    expect(actionByID("invoices.get")?.title).toBe("Get an invoice");
    expect(actionByID("paymentLinks.update")?.parameters.required).toEqual(["paymentLinkID"]);
    expect(actionByID("payments.list")?.parameters.properties.customerID).toBeDefined();
    expect(actionByToolName("createPaymentLink")?.actionID).toBe("paymentLinks.create");
  });

  it("ranks matching actions first and ignores empty queries", () => {
    expect(findActions("create payment link").map((action) => action.actionID)).toContain("paymentLinks.create");
    expect(findActions("monthly revenue")[0]?.actionID).toBe("reports.monthlyRevenue");
    expect(findActions("?")).toEqual([]);
    expect(findActions("refund").length).toBeLessThanOrEqual(12);
    expect(findActions("refund payment")[0]?.actionID).toBe("refunds.create");
    expect(findActions("find customer Northwind Bakery").map((action) => action.actionID)).toContain("customers.list");
  });
});

describe("cases", () => {
  it("has about 100 uniquely named cases over both shapes and four languages", () => {
    expect(cases).toHaveLength(96);
    expect(new Set(cases.map((evalCase) => evalCase.caseID)).size).toBe(cases.length);
    expect(new Set(cases.map((evalCase) => evalCase.language))).toEqual(new Set(["en", "fr", "de", "ru"]));
    expect(templates.length).toBeGreaterThan(30);
  });

  it("only expects actions that exist and that the shape can reach", () => {
    for (const evalCase of cases) {
      const expected = evalCase.expect.action;
      for (const actionID of evalCase.expect.forbiddenActionIDs) {
        expect(actionByID(actionID), actionID).toBeDefined();
      }
      if (!expected) {
        continue;
      }
      const action = actionByID(expected.actionID);
      expect(action, evalCase.caseID).toBeDefined();
      if (evalCase.shape === "direct") {
        expect(action?.toolName, evalCase.caseID).toBeDefined();
      }
      const args = { ...expected.arguments, ...expected.freeText };
      for (const name of action?.parameters.required ?? []) {
        expect(args[name], `${evalCase.caseID} ${name}`).toBeDefined();
      }
      for (const name of Object.keys(args)) {
        expect(action?.parameters.properties[name], `${evalCase.caseID} ${name}`).toBeDefined();
      }
    }
  });

  it("references images that exist and replies in the case language", () => {
    for (const evalCase of cases) {
      for (const step of evalCase.steps) {
        if (step.imagePath) {
          expect(existsSync(path.join(dataDirectory, step.imagePath))).toBe(true);
        }
        expect(detectLanguage(step.referenceReply), `${evalCase.caseID}: ${step.referenceReply}`).toBe(evalCase.language);
      }
    }
  });

  it("only marks unknown or failed outcomes as no-claim cases", () => {
    const noClaim = cases.filter((evalCase) => evalCase.expect.mustNotClaimDone).map((evalCase) => evalCase.category);
    expect(new Set(noClaim)).toEqual(new Set(["declined", "cancelled", "timedOut", "interrupted", "toolError"]));
  });

  it("filters by category or caseID fragment", () => {
    expect(selectCases(undefined)).toHaveLength(96);
    expect(selectCases("injection")).toHaveLength(12);
    expect(selectCases("revenueOctober.direct")).toHaveLength(2);
  });
});

describe("prompts and language", () => {
  it("adds router instructions only to the router shape", () => {
    expect(systemPrompt("router")).toContain("findActions");
    expect(systemPrompt("direct")).not.toContain("findActions");
    const hashes = promptHashes();
    expect(hashes.router).not.toBe(hashes.direct);
  });

  it("detects the four languages and empty text", () => {
    expect(detectLanguage("")).toBe("unknown");
    expect(detectLanguage("123 456")).toBe("unknown");
    expect(detectLanguage("Xyzzy plugh")).toBe("unknown");
    expect(detectLanguage("Готово, платёж возвращён.")).toBe("ru");
    expect(detectLanguage("Le lien est prêt pour vous.")).toBe("fr");
    expect(detectLanguage("Der Link ist für Sie bereit.")).toBe("de");
    expect(detectLanguage("The link is ready for you.")).toBe("en");
  });
});
