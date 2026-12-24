import { beforeEach, expect, it, vi } from "vitest";
import { createSiteTools } from "../src/loader/siteTools.js";
import { parseLoaderMessage, parsePanelMessage } from "../src/shared/messages.js";
import type { LoaderMessage } from "../src/shared/messages.js";

let sent: LoaderMessage[];
let tools: ReturnType<typeof createSiteTools>;
const card = { title: "Tell me", rows: [{ label: "Product", value: "Norr" }], confirm: "Yes", contact: { label: "E-mail", required: true } };
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  sent = [];
  tools = createSiteTools((message) => sent.push(message), "fr");
});

it("runs a read at once and a request only after the End User confirms", async () => {
  const run = vi.fn((_args: object, given: { contact: string }) => ({ done: given.contact !== "" }));
  tools.register("readStock", { run: () => ({ stock: 3 }) });
  tools.register("requestRestock", { card: () => card, run });
  tools.receive({ kind: "tool", requestID: 1, name: "readStock", text: "{}" });
  tools.receive({ kind: "tool", requestID: 2, name: "requestRestock", text: '{"productID":"a"}' });
  await settled();
  expect(sent.slice(2)).toEqual(expect.arrayContaining([{ kind: "toolResult", requestID: 1, ok: true, text: '{"stock":3}', view: undefined }, { kind: "toolCard", requestID: 2, card }]));
  expect(run).not.toHaveBeenCalled();
  tools.receive({ kind: "toolConfirm", requestID: 2, contact: "ana@mail.example", edits: {} });
  tools.receive({ kind: "toolConfirm", requestID: 2, contact: "ana@mail.example", edits: {} });
  await settled();
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith({ productID: "a" }, { contact: "ana@mail.example", locale: "fr" });
  expect(JSON.stringify(sent.at(-1))).not.toContain("ana@");
});

it("never runs a request that was stopped, unknown or without a proper card", async () => {
  const run = vi.fn();
  tools.register("stopped", { card: () => card, run });
  tools.register("broken", { card: () => ({ title: 3 }) as unknown as typeof card, run });
  tools.receive({ kind: "tool", requestID: 1, name: "stopped", text: "{}" });
  tools.receive({ kind: "tool", requestID: 2, name: "broken", text: "{}" });
  tools.receive({ kind: "tool", requestID: 3, name: "nothing", text: "{}" });
  await settled();
  tools.receive({ kind: "toolStop", requestID: 1 });
  for (const requestID of [1, 2, 3]) {
    tools.receive({ kind: "toolConfirm", requestID, contact: "", edits: {} });
  }
  await settled();
  expect(run).not.toHaveBeenCalled();
  expect(sent.filter((message) => message.kind === "toolResult" && !message.ok)).toHaveLength(2);
  expect(() => tools.register("bad name!", { run })).toThrow();
});

it("gives the card and the action the language, and only the changes that the card allowed", async () => {
  const run = vi.fn();
  const editable = { ...card, rows: [{ label: "Product", value: "Norr", name: "productID" }, { label: "Message", value: "Hi", name: "message", editable: true, long: true }] };
  const drawn = vi.fn(() => editable);
  tools.register("write", { card: drawn, run });
  tools.receive({ kind: "tool", requestID: 1, name: "write", text: '{"productID":"a","message":"Hi"}' });
  await settled();
  expect(drawn).toHaveBeenCalledWith({ productID: "a", message: "Hi" }, { locale: "fr" });
  tools.receive({ kind: "toolConfirm", requestID: 1, contact: "", edits: { message: "Hello", productID: "b", price: "0" } });
  await settled();
  expect(run).toHaveBeenCalledWith({ productID: "a", message: "Hello" }, { contact: "", locale: "fr" });
});

it("checks the rows of a card and the edits of a panel", () => {
  const rows = [{ label: "A", value: "a", name: "a", editable: true }, { label: "B", value: "b", editable: true }, { label: "C", value: "c", name: "__proto__", editable: true }, { label: "D", value: "d".repeat(3000), name: "d" }];
  const parsed = parseLoaderMessage({ kind: "toolCard", requestID: 1, card: { ...card, rows, receipt: "Sent" } });
  expect(parsed).toMatchObject({ card: { receipt: "Sent", rows: [{ label: "A", value: "a", name: "a", editable: true }, { label: "B", value: "b" }, { label: "C", value: "c" }, { label: "D", value: "d".repeat(2000) }] } });
  expect(parsed?.kind === "toolCard" && parsed.card.rows.map((row) => row.editable)).toEqual([true, undefined, undefined, undefined]);
  const confirm = (edits: unknown) => parsePanelMessage({ kind: "toolConfirm", requestID: 1, contact: "", edits });
  expect(confirm({ a: "x" })).toMatchObject({ edits: { a: "x" } });
  expect(confirm(undefined)).toMatchObject({ edits: {} });
  for (const edits of [{ a: 3 }, { a: "x".repeat(2001) }, { "a b": "x" }, { constructor: "x" }, JSON.parse('{"__proto__":"x"}'), "text", Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`a${index}`, "x"]))]) {
    expect(confirm(edits)).toBeUndefined();
  }
});

it("cuts a card to what the panel shows and drops malformed messages", () => {
  const long = parseLoaderMessage({ kind: "toolCard", requestID: 1, card: { ...card, title: "t".repeat(500), rows: Array.from({ length: 30 }, () => ({ label: "a", value: "b" })) } });
  expect(long).toMatchObject({ kind: "toolCard", card: { title: "t".repeat(160) } });
  expect(long?.kind === "toolCard" && long.card.rows).toHaveLength(8);
  expect(parseLoaderMessage({ kind: "tools", names: ["ok", "not ok", 3] })).toEqual({ kind: "tools", names: ["ok"] });
  expect(parsePanelMessage({ kind: "tool", requestID: 1, name: "a b", text: "{}" })).toBeUndefined();
  expect(parsePanelMessage({ kind: "toolConfirm", requestID: 1, contact: "x".repeat(201) })).toBeUndefined();
});
