import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Proposal } from "../src/contract.js";
import { ConnectorRefusal } from "../src/staff/connectorAPI.js";
import type { ConnectorAPI } from "../src/staff/connectorAPI.js";
import { ProposalCard } from "../src/staff/proposalCard.js";
import { staffTexts } from "../src/staff/staffTexts.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const waiting: Proposal = { proposalID: "p1", tool: "proposePurchaseOrder", title: "Order 8", note: "", about: [], outcomes: [], others: [], state: "waiting", fields: [{ name: "quantity", label: "Quantity", kind: "number", before: null, value: 8, editable: true, minimum: 1, maximum: 20 }] };
const proposal = waiting;
let element: HTMLElement;
let root: Root;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => act(() => root.unmount()));

function show(api: Partial<ConnectorAPI>, onDecided: (proposal: Proposal) => Promise<void> | void = () => undefined, proposal: Proposal = waiting) {
  return act(async () => root.render(<ProposalCard api={{ proposal: async () => proposal, ...api } as ConnectorAPI} texts={staffTexts("en")} proposal={proposal} onDecided={onDecided} />));
}

const press = (label: string) =>
  act(async () => {
    [...element.querySelectorAll("button")].find((button) => button.textContent === label || button.getAttribute("aria-label") === label)?.click();
  });

it("sends the edited value once, even on a double click", async () => {
  const apply = vi.fn(async () => ({ ...proposal, state: "applied" as const, summary: "Order of 7" }));
  const onDecided = vi.fn();
  await show({ apply }, onDecided);
  await press("Quantity −1");
  await act(async () => {
    const approve = element.querySelector<HTMLButtonElement>(".approve");
    approve?.click();
    approve?.click();
  });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith("p1", { quantity: 7, outcome: "approve" });
  expect(element.textContent).toContain("Done. Order of 7");
  expect(onDecided).toHaveBeenCalledTimes(1);
});

it("reads the outcome again when the answer is lost, and never applies twice by itself", async () => {
  const apply = vi.fn(() => Promise.reject(new Error("network")));
  const read = vi.fn<ConnectorAPI["proposal"]>().mockResolvedValueOnce(proposal).mockRejectedValueOnce(new Error("network")).mockResolvedValue({ ...proposal, state: "applied", summary: "Order of 8" });
  await show({ apply, proposal: read });
  await press("Approve");
  expect(element.textContent).toContain("did not confirm");
  expect(element.querySelector(".approve")).toBeNull();
  await press("Check again");
  expect(element.textContent).toContain("Done. Order of 8");
  expect(apply).toHaveBeenCalledTimes(1);
});

it("keeps the card open when the back office refuses a value", async () => {
  await show({ apply: () => Promise.reject(new ConnectorRefusal("notAllowed")) });
  await press("Approve");
  expect(element.textContent).toContain("Your role does not allow this change.");
  expect(element.querySelector(".approve")).not.toBeNull();
});

it("says when the Assistant was not told of the decision", async () => {
  await show({ refuse: async () => ({ ...proposal, state: "refused" }) }, () => Promise.reject(new Error("offline")));
  await press("Not now");
  expect(element.textContent).toContain("Left as it is. Nothing changed.");
  expect(element.textContent).toContain("was not told");
});

it("sends an amount with its cents as it was typed, and crosses out only what changes", async () => {
  const apply = vi.fn(async () => ({ ...proposal, state: "applied" as const }));
  const amount = { kind: "price" as const, editable: true, unit: "€" };
  await show({ apply }, undefined, { ...proposal, fields: [{ ...amount, name: "regularPrice", label: "Regular price", before: "1290", value: "1290" }, { ...amount, name: "salePrice", label: "Sale price", before: "1100", value: "1000" }] });
  expect([...element.querySelectorAll("del")].map((old) => old.textContent)).toEqual(["€1,100"]);
  const input = element.querySelector<HTMLInputElement>('[aria-label="Sale price"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "999,50");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Approve");
  expect(apply).toHaveBeenCalledWith("p1", { regularPrice: "1290", salePrice: "999,50", outcome: "approve" });
});

it("sends the lines that stay ticked, and leaves out the ones that start unticked", async () => {
  const apply = vi.fn(async () => ({ ...proposal, state: "applied" as const }));
  const line = { kind: "price" as const, editable: true, unit: "€" };
  await show({ apply }, undefined, { ...proposal, fields: [{ ...line, name: "red", label: "Red strap", before: "40", value: "36", tick: "in" }, { ...line, name: "blue", label: "Blue strap", before: "45", value: "40.50", tick: "in" }, { ...line, name: "old", label: "Old strap", before: "30", value: "28", tick: "out" }] });
  const ticks = () => [...element.querySelectorAll('[role="checkbox"]')].map((box) => box.getAttribute("aria-checked"));
  expect(ticks()).toEqual(["true", "true", "false"]);
  await press("Blue strap");
  expect(ticks()).toEqual(["true", "false", "false"]);
  await press("Approve");
  expect(apply).toHaveBeenCalledWith("p1", { red: "36", blue: "", old: "", outcome: "approve" });
});

it("shows the new facts before it approves a card that changed", async () => {
  const next: Proposal = { ...proposal, proposalID: "p2", note: "Now 3 left." };
  const apply = vi.fn(async () => ({ ...next, state: "applied" as const, summary: "Order of 7" }));
  const read = vi.fn<ConnectorAPI["proposal"]>().mockResolvedValueOnce({ ...proposal, outdated: true }).mockResolvedValue(next);
  await show({ apply, again: async () => next, proposal: read });
  await press("Quantity −1");
  await press("Approve");
  expect(apply).not.toHaveBeenCalled();
  expect(element.textContent).toContain("Now 3 left.");
  expect(element.textContent).toContain("Updated after your last decision.");
  await press("Approve");
  expect(apply).toHaveBeenCalledWith("p2", { quantity: 7, outcome: "approve" });
});

it("offers the free times of a refusal as buttons", async () => {
  const card: Proposal = { ...proposal, fields: [{ name: "start", label: "Time", kind: "text", before: null, value: "13:30", editable: true }] };
  const apply = vi.fn().mockRejectedValueOnce(new ConnectorRefusal("Inès is not free on Thursday at 13:30. Free that day at 11:30, 14:30.")).mockResolvedValue({ ...card, state: "applied" });
  await show({ apply }, undefined, card);
  await press("Approve");
  expect([...element.querySelectorAll(".choices button")].map((button) => button.textContent)).toEqual(["11:30", "14:30"]);
  await press("14:30");
  await press("Approve");
  expect(apply).toHaveBeenLastCalledWith("p1", { start: "14:30", outcome: "approve" });
});
