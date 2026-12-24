import { startFakeProxy } from "../../service/tests/helpers/fakeProxy.js";
import type { FakeProxy } from "../../service/tests/helpers/fakeProxy.js";
import { lastQuestion, textReply, toolCallReply, transcript } from "../../service/tests/helpers/tools.js";
import type { ChatRequest } from "../../service/tests/helpers/tools.js";
import { isTitleRequest } from "../../service/tests/helpers/fakeProxy.js";

function contentOf(request: ChatRequest): string {
  return request.messages.map((message) => String(message.content ?? "")).join("\n");
}

/*
 * A question written "call name {arguments}; name {arguments}" asks for these
 * tools, so a check drives them without a real model. The answer after them
 * repeats their results.
 */
function toolReply(request: ChatRequest) {
  const [, written] = /^call (.*)$/s.exec(lastQuestion(request).trim()) ?? [];
  if (!written) {
    return undefined;
  }
  const last = transcript(request).at(-1);
  if (last?.role === "tool") {
    return textReply(`Tool said: ${last.content ?? ""}`);
  }
  return toolCallReply(
    written.split("; ").map((call, index) => {
      const at = call.indexOf(" ");
      return { callID: `call${index}x${Date.now()}`, name: call.slice(0, at), parts: [call.slice(at + 1)] };
    }),
  );
}

function reply(request: ChatRequest) {
  const tools = toolReply(request);
  if (tools) {
    return tools;
  }
  const content = contentOf(request);
  const titles = [...content.matchAll(/^Title: (.*)$/gm)].map((match) => match[1]);
  const products = [...content.matchAll(/^Product data \(schema\.org\): (.*)$/gm)].at(-1)?.[1] ?? "";
  const facts = [...content.matchAll(/^Facts given by the site: (.*)$/gm)].at(-1)?.[1] ?? "none";
  const price = /"price":"([\d.]+)"/.exec(products)?.[1] ?? "unknown";
  if (content.includes("très longue")) {
    return textReply(...Array.from({ length: 200 }, () => "A long scripted sentence that goes on. "));
  }
  return textReply(`Scripted reply.\n\n- Page: ${titles.at(-1) ?? "none"}\n- Price: ${price}\n- Fact: ${facts}`);
}

export async function startScriptedModel(): Promise<FakeProxy> {
  const fake = await startFakeProxy();
  fake.set({
    frameDelayMs: 40,
    responder: (request) => {
      if (isTitleRequest(JSON.stringify(request))) {
        fake.set({ titleDeltas: ["Scripted conversation"] });
        return undefined;
      }
      return reply(request);
    },
  });
  return fake;
}
