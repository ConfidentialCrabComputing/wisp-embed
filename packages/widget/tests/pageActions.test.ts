import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pageActions } from "../src/loader/pageActions.js";
import type { SiteTool } from "../src/loader/siteTools.js";
import { toolViewOf } from "../src/shared/toolView.js";

const moves = { afterAnswer: vi.fn((work: () => void) => work()), go: vi.fn(), uncover: vi.fn() };
const given = { contact: "", locale: "en" as const };
let tools: Record<string, SiteTool>;
const run = async (name: string, args: Record<string, unknown> = {}) => (tools[name] as SiteTool).run(args, given);
const field = <E extends HTMLElement>(selector: string) => document.querySelector(selector) as E;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  Element.prototype.scrollIntoView = vi.fn();
  document.body.innerHTML = `<nav><a href="/delivery">Delivery</a><a href="/logout">Log out</a><a href="https://elsewhere.example/a">Elsewhere</a></nav>
    <main><h1>Contact</h1><p>We answer <b>within a day</b>.</p><form>
    <label>Your name<input name="name"></label><label>City<select><option></option><option>Nantes</option><option>Lyon</option></select></label>
    <fieldset><legend>Mount</legend><label><input type="radio" name="mount" value="e">Sony E</label><label><input type="radio" name="mount" value="z">Nikon Z</label></fieldset>
    <label><input type="checkbox" name="terms">I accept the terms</label><input type="password" aria-label="Password"><input aria-label="Card number" autocomplete="cc-number">
    <button type="submit">Send</button></form><button>Pay now</button><button>Show the map</button></main>`;
  tools = pageActions(moves, "en");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("opens a page of the site after the answer, and never one that leaves, signs out or does not exist", async () => {
  const fetch = vi.fn(async (url: URL) => ({ status: [200, 404][Number(url.pathname === "/nowhere")] }));
  vi.stubGlobal("fetch", fetch);
  await run("openPage", { page: "/delivery?add-to-cart=12", show: "30 days" });
  expect(moves.go).toHaveBeenCalledWith(`${location.origin}/delivery`, "30 days");
  for (const page of ["https://elsewhere.example/a", "javascript:alert(1)", "/logout", "/wp-admin/users.php", "/nowhere"]) {
    await expect(run("openPage", { page }), page).rejects.toThrow();
  }
  expect(moves.go).toHaveBeenCalledTimes(1);
});

it("opens a page that answers a GET but drops a HEAD, and none when the site does not answer", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_url: URL, { method }: RequestInit) => {
    if (method === "HEAD") {
      throw new TypeError("Failed to fetch");
    }
    return { status: 200 };
  }));
  await run("openPage", { page: "/order" });
  expect(moves.go).toHaveBeenCalledWith(`${location.origin}/order`, "");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  await expect(run("openPage", { page: "/offline" })).rejects.toThrow("No page at /offline");
});

it("points at words of the page and lists the links that can be opened", async () => {
  expect(await run("showOnPage", { words: "Within a DAY" })).toEqual({ shown: "within a day" });
  await expect(run("showOnPage", { words: "free delivery" })).rejects.toThrow("not on the open page");
  expect(await run("readLinks")).toEqual([{ text: "Delivery", page: "/delivery" }]);
});

it("reads a form without what was typed, fills it, and takes it back", async () => {
  field<HTMLInputElement>("[name=name]").value = "Ana Prats";
  const read = JSON.stringify(await run("readForms"));
  expect(read).toContain("Nikon Z");
  expect(read).not.toMatch(/Ana Prats|Password|Card number/);
  const heard = vi.fn();
  field("[name=name]").addEventListener("input", heard);
  const result = await run("fillFields", { fields: [{ name: "Your name", value: "Odette" }, { name: "City", value: "nantes" }, { name: "Mount", value: "Nikon Z" }, { name: "I accept the terms", value: "yes" }, { name: "Password", value: "x" }] });
  expect(result).toMatchObject({ filled: ["Your name", "City", "Mount"], problems: [expect.stringContaining("ticks this one"), expect.stringContaining("no such field")] });
  expect(heard).toHaveBeenCalled();
  expect([field<HTMLInputElement>("[name=name]").value, field<HTMLSelectElement>("select").value, field<HTMLInputElement>("[value=z]").checked, field<HTMLInputElement>("[name=terms]").checked]).toEqual(["Odette", "Nantes", true, false]);
  const view = toolViewOf(await tools.fillFields?.view?.(result, { args: {}, locale: "en" }));
  expect(view?.buttons).toEqual([{ label: "Undo", tool: "takeBackFields", args: {} }]);
  await run("takeBackFields");
  expect([field<HTMLInputElement>("[name=name]").value, field<HTMLSelectElement>("select").value, field<HTMLInputElement>("[value=z]").checked]).toEqual(["Ana Prats", "", false]);
});

it("presses a button only through a card, and leaves the last step and passwords to the person", async () => {
  const pressed = vi.fn();
  document.querySelectorAll("button").forEach((button) => button.addEventListener("click", (event) => {
    event.preventDefault();
    pressed(button.textContent);
  }));
  const card = (name: string) => tools.pressButton?.card?.({ name }, { locale: "en" });
  expect(card("Show the map")).toMatchObject({ title: "Press “Show the map”" });
  expect(pressed).not.toHaveBeenCalled();
  for (const name of ["Pay now", "Send", "Delete all"]) {
    expect(() => card(name), name).toThrow();
  }
  await run("pressButton", { name: "Show the map" });
  expect(pressed.mock.calls).toEqual([["Show the map"]]);
});

it("draws only what a view may hold", () => {
  const view = toolViewOf({ title: "Shown", items: [{ title: "Lens", image: "https://elsewhere.example/a.jpg", buttons: [{ label: "Go", tool: "bad name!", args: {} }, { label: "Say", say: "Hello" }] }, { detail: "no title" }], buttons: Array.from({ length: 9 }, () => ({ label: "Undo", tool: "undo", args: {} })) });
  expect(view?.items).toEqual([{ title: "Lens", buttons: [{ label: "Say", say: "Hello" }] }]);
  expect(view?.buttons).toHaveLength(6);
  expect([toolViewOf({}), toolViewOf(null), toolViewOf({ items: "x" })]).toEqual([undefined, undefined, undefined]);
});

it("still opens the page when words were to be shown there in the same answer", async () => {
  const waiting: (() => void)[] = [];
  moves.afterAnswer.mockImplementation((work) => waiting.splice(0, 1, work));
  await run("openPage", { page: "/delivery" });
  await run("showOnPage", { words: "within a day" });
  waiting[0]?.();
  expect(moves.go).toHaveBeenCalledWith(`${location.origin}/delivery`, "within a day");
});
