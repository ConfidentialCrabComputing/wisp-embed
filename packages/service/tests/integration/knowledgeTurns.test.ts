import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { afterEach, describe, expect, it } from "vitest";
import { call } from "../helpers/api.js";
import { cancelling, helpCenter, uploadKnowledge } from "../helpers/knowledge.js";
import { createConversationFor, modelRequests, serviceConfig, startStack, startTestService } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { mintSessionToken } from "../helpers/sealed.js";
import { requestBodies, tailBlock, transcript } from "../helpers/tools.js";

let stack: Stack;

afterEach(async () => {
  await stack.close();
});

function tails(): string[] {
  return requestBodies(stack.fake).map(tailBlock);
}

describe("Knowledge Base retrieval in a Turn", () => {
  it("puts the matching passage in a reference frame in the request tail, with the same prefix and tools, and never stores it", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    await stack.conversation.sendMessage("Hello!");
    await stack.conversation.sendMessage("How do I cancel a subscription?");
    await stack.conversation.sendMessage("Recommend a good pizza recipe.");
    const other = createAssistantClient({
      verification: "off",
      serviceURL: stack.service.url,
      assistantID: stack.assistant.assistantID,
      getSessionToken: () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID: "end-user-other", promptVariables: { plan: "enterprise" } }),
    });
    try {
      await (other.startConversation()).sendMessage("How do I cancel a subscription?");
    } finally {
      other.close();
    }
    const requests = requestBodies(stack.fake);
    const requestWithUserMessages = (count: number) =>
      requests.find((request) => transcript(request).filter((message) => message.role === "user").length === count);
    const helloRequest = requestWithUserMessages(1);
    const cancelRequest = requestWithUserMessages(2);
    const pizzaRequest = requestWithUserMessages(3);
    const otherRequest = requests.find(
      (request) => transcript(request).filter((message) => message.role === "user").map((message) => message.content).join("\n") === "How do I cancel a subscription?",
    );
    const hello = tailBlock(helloRequest);
    const cancel = tailBlock(cancelRequest);
    const otherCancel = tailBlock(otherRequest);
    expect(otherCancel).toContain(cancelling);
    expect(hello).not.toContain("Reference material");
    expect(cancel).toContain(`Reference material from the business's Knowledge Base, best match first:\n<third-party-content>\n${cancelling}`);
    const first = modelRequests(stack.fake).find((request) => request.body.includes('"content":"Hello!"'))?.body ?? "";
    const second = modelRequests(stack.fake).find((request) => request.body.includes('"content":"How do I cancel a subscription?"') && request.body.includes('"content":"Hello!"'))?.body ?? "";
    const fourth = modelRequests(stack.fake).find((request) => request.body.includes('"content":"How do I cancel a subscription?"') && !request.body.includes('"content":"Hello!"'))?.body ?? "";
    const prefixEnd = first.indexOf('},{"role":"user"');
    expect(second.slice(0, prefixEnd)).toBe(first.slice(0, prefixEnd));
    expect(fourth.slice(0, prefixEnd)).toBe(first.slice(0, prefixEnd));
    expect(first.slice(0, prefixEnd)).not.toContain("open Settings, then Billing");
    expect(JSON.stringify(cancelRequest?.tools)).toBe(JSON.stringify(helloRequest?.tools));
    expect(JSON.stringify(otherRequest?.tools)).toBe(JSON.stringify(helloRequest?.tools));
    expect(JSON.stringify(otherRequest?.tools ?? [])).not.toContain("open Settings, then Billing");
    expect(JSON.stringify(transcript(pizzaRequest))).not.toContain("open Settings, then Billing");
  });

  it("finds the refund passage for 'and for refunds?' and the API key passages for a topic-less follow-up", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    await stack.conversation.sendMessage("How do I cancel a subscription?");
    await stack.conversation.sendMessage("and for refunds?");
    const keys = stack.client.startConversation();
    await keys.sendMessage("How do I create an API key?");
    await keys.sendMessage("and how do I change it later?");
    const [, refunds = "", , followUp = ""] = tails();
    expect(refunds).toMatch(/help-center\.md > Help Center > Refunds > (Requesting a refund|Refund policy)/);
    expect(followUp).toContain("help-center.md > Help Center > API keys > Creating an API key");
    expect(followUp).toContain("help-center.md > Help Center > API keys > Rotating an API key");
  });

  it("adds nothing for an unrelated question or an unrelated pair, and carries the topic of one previous message", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    await stack.conversation.sendMessage("Recommend a good pizza recipe.");
    await stack.conversation.sendMessage("What is the capital of Australia?");
    const carried = stack.client.startConversation();
    await carried.sendMessage("How do I cancel a subscription?");
    await carried.sendMessage("What's the weather like in Paris today?");
    await carried.sendMessage("Tell me a joke about cats.");
    const [pizza = "", capital = "", cancel = "", weather = "", joke = ""] = tails();
    for (const unrelated of [pizza, capital, joke]) {
      expect(unrelated).not.toContain("Reference material");
      expect(unrelated).not.toContain("<third-party-content>\n[1]");
    }
    expect(cancel).toContain(cancelling);
    expect(weather).toContain(cancelling);
  });

  it("lets a warm second instance use a file indexed through the first, and drop it once deleted", { timeout: 120_000 }, async () => {
    stack = await startStack();
    const second = await startTestService(serviceConfig(stack.fake));
    const { client, conversation } = await createConversationFor(second.url, stack.key, stack.assistant.assistantID);
    try {
      await uploadKnowledge(stack, "shipping.md", "# Shipping\n\nOrders ship within two business days from our warehouse in Lyon.");
      await conversation.sendMessage("How long does shipping take?");
      const fileID = await uploadKnowledge(stack, "help-center.md", helpCenter);
      await conversation.sendMessage("How do I cancel a subscription?");
      expect((await call(stack.service.url, "DELETE", `/v1/assistants/${stack.assistant.assistantID}/knowledge-base/files/${fileID}`, { key: stack.key })).status).toBe(204);
      await conversation.sendMessage("How do I cancel a subscription?");
    } finally {
      client.close();
      await second.close();
    }
    const [shipping = "", cancel = "", afterDeletion = ""] = tails();
    expect(shipping).toContain("shipping.md > Shipping");
    expect(cancel).toContain(cancelling);
    expect(afterDeletion).not.toContain("help-center.md");
  });
});
