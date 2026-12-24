import { expect, it } from "vitest";
import type { ClientTool } from "../src/assistantDocument.js";
import { createWrittenCalls } from "../src/writtenCalls.js";

const tool = (name: string, properties: object): ClientTool => ({ name, description: name, parameters: { type: "object", properties }, timeoutSeconds: 30 }) as ClientTool;
const tools = [tool("readStock", { search: { type: "string" } }), tool("addToCart", { items: { type: "array" } })];

function read(pieces: string[], offered = tools) {
  const written = createWrittenCalls(offered);
  const shown = pieces.map((piece) => written.pass(piece)).join("");
  return { shown, ...written.finish() };
}

it("turns a call written as text into a call that nobody reads", () => {
  const text = "Je regarde.\n<tool_call>\n<function=readStock>\n<parameter=search>\nFujifilm\n</parameter>\n</function>\n</tool_call>";
  expect(read([...text])).toEqual({ shown: "Je regarde.\n", calls: [{ name: "readStock", arguments: '{"search":"Fujifilm"}' }], text: "" });
  expect(read(['<tool_call>{"name":"readStock","arguments":{"search":"a"}}</tool_call>']).calls).toEqual([{ name: "readStock", arguments: '{"search":"a"}' }]);
});

it("reads several calls and values that are not text", () => {
  const { calls } = read(['<tool_call><function=addToCart><parameter=items>[{"productID":"14"}]</parameter></function></tool_call>\n<tool_call><function=readStock></function></tool_call>']);
  expect(calls).toEqual([{ name: "addToCart", arguments: '{"items":[{"productID":"14"}]}' }, { name: "readStock", arguments: "{}" }]);
});

it("leaves text that only looks like a call", () => {
  expect(read(["a < b and <tool", "s>"])).toEqual({ shown: "a < b and <tools>", calls: [], text: "" });
  expect(read(["Write <tool_call> in your log"])).toEqual({ shown: "Write ", calls: [], text: "<tool_call> in your log" });
  expect(read(["<tool_call><function=unknown></function></tool_call>"]).calls).toEqual([]);
  expect(read(["<tool_call>"], [])).toEqual({ shown: "<tool_call>", calls: [], text: "" });
});
