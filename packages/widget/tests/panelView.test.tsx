import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dayMarks } from "../src/panel/messageTimes.js";
import type { PanelActions, PanelModel } from "../src/panel/panelModel.js";
import { PanelView } from "../src/panel/panelView.js";
import { fixtureModel, samplePresentation } from "../src/preview/fixtures.js";

const look = { ...samplePresentation, locale: "en" as const, starterQuestions: ["Which bag?"] };
const actions = { ask: vi.fn(), close: vi.fn(), resize: vi.fn(), setDraft: vi.fn() } as unknown as PanelActions;
let root: Root;
let body: HTMLElement;

const draw = (model: PanelModel) => act(async () => root.render(<PanelView model={model} actions={actions} />));
const click = (selector: string) => act(async () => body.querySelector<HTMLElement>(selector)?.click());
const type = (selector: string, text: string) =>
  act(async () => {
    const field = body.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  body = document.createElement("div");
  document.body.append(body);
  root = createRoot(body);
});

afterEach(async () => {
  await act(async () => root.unmount());
  body.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("waits for the End User while a card is open, and sends only what they changed", async () => {
  const model = fixtureModel(look, "card");
  const [pending] = model.requests;
  const confirm = vi.fn();
  const memory = { read: () => "zoe@example.com", write: vi.fn() };
  await draw({ ...model, requests: [{ ...(pending as NonNullable<typeof pending>), confirm, contact: memory }] });
  expect(body.querySelector('[aria-label="Stop"]')).toBeNull();
  expect(body.querySelector(".thinking")).toBeNull();
  expect(body.querySelector(".composer textarea")?.getAttribute("placeholder")).toBe("Answer the card, or write");
  expect(document.activeElement?.getAttribute("name")).toBe("contact");
  await click(".confirm");
  expect(confirm).toHaveBeenLastCalledWith("zoe@example.com", {});
  await type(".request textarea", "Tomorrow");
  await click(".confirm");
  expect(confirm).toHaveBeenLastCalledWith("zoe@example.com", { row1: "Tomorrow" });
  await click(".forget");
  expect(memory.write).toHaveBeenCalledWith("");
  await click(".confirm");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(body.querySelector('[role="alert"]')?.textContent).toContain("e-mail");
});

it("suggests questions only before the first one, and offers to call", async () => {
  await draw({ ...fixtureModel(look, "conversation"), messages: [] });
  expect(body.querySelector(".suggestions")?.textContent).toContain("Which bag?");
  await draw(fixtureModel(look, "conversation"));
  expect(body.querySelector(".suggestions")).toBeNull();
  await draw(fixtureModel(look, "phone"));
  expect(body.querySelector(".suggestions")).toBeNull();
  expect(body.querySelector(".call")?.textContent).toBe("Call +33 1 99 00 27 14");
  await draw(fixtureModel({ ...look, locale: "fr" }, "phone"));
  expect(body.querySelector(".call")?.textContent).toBe("Appeler +33 1 99 00 27 14");
});

it("closes on Escape wherever the focus is", async () => {
  await draw(fixtureModel(look, "conversation"));
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(actions.close).toHaveBeenCalledTimes(1);
});

it("writes the days between messages only when some are not of today", () => {
  const now = new Date(2026, 11, 23, 18).getTime();
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
  expect(dayMarks([at(23, 9), undefined], now, "en")).toEqual([undefined, undefined]);
  expect(dayMarks([at(1, 9), at(1, 23), at(22, 23), undefined], now, "en")).toEqual([expect.stringMatching(/1 December|December 1/), undefined, "yesterday", "today"]);
  expect(dayMarks([at(22, 9)], now, "fr")).toEqual(["hier"]);
});

it("says that an answer was cut, and asks again with the same words", async () => {
  const model = fixtureModel(look, "conversation");
  await draw({ ...model, isCut: true, messages: [{ key: "q", role: "user", text: "Which bag fits?" }] });
  expect(body.querySelector(".messages")?.textContent).toContain("The answer was interrupted.");
  await click(".suggestions button");
  expect(actions.ask).toHaveBeenLastCalledWith("Which bag fits?");
});

it("shows what waits for the end of an answer, and no half written link", async () => {
  await draw({ ...fixtureModel(look, "conversation"), isReplying: true, reply: "Take the [Tour bag 1", queued: "And in black?" });
  expect(body.querySelector("[data-queued]")?.textContent).toBe("And in black?");
  expect(body.querySelector("[data-newest]")?.textContent).toBe("Take the Tour bag 1");
});

it("names who runs the assistant beside Wisp, and links to them only when they have an address", async () => {
  const model = fixtureModel(look, "conversation");
  const signed = () => body.querySelector(".powered");
  await draw(model);
  expect(signed()?.textContent?.trim()).toBe("Powered by");
  await draw({ ...model, madeBy: { name: "Atelier Nord", address: "" } });
  expect(signed()?.textContent).toMatch(/^By\s*Atelier Nord\s*with/);
  expect(signed()?.querySelector("a")).toBeNull();
  await draw({ ...model, madeBy: { name: "Atelier Nord", address: "https://ateliernord.example" } });
  const link = signed()?.querySelector("a");
  expect([link?.getAttribute("href"), link?.target, link?.rel]).toEqual(["https://ateliernord.example", "_blank", "noopener noreferrer"]);
});
