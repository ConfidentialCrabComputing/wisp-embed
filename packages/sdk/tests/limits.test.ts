import { describe, expect, it } from "vitest";
import { scripted, sse, started, toolCall } from "./helpers/scripted.js";

const limit = { kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-20T00:00:00.000Z" };

describe("a Turn refused by a limit", () => {
  it("ends the send with its scope and retry time, sending nothing more", async () => {
    const { bodies, conversation } = scripted([() => sse([limit])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "limit", scope: "endUserDay", retryAt: "2026-11-20T00:00:00.000Z" });
    expect(bodies).toHaveLength(1);
  });

  it("ends the send with each scope of an Assistant's caps, and with endUserDay for a scope it does not know", async () => {
    const scopes = ["assistantDay", "assistantMonth", "assistantConcurrentTurns", "weekly"];
    const { conversation } = scripted(scopes.map((scope) => () => sse([{ ...limit, scope }])));
    const outcomes = [];
    for (const scope of scopes) {
      outcomes.push(await conversation.sendMessage(scope));
    }
    expect(outcomes.map((outcome) => outcome.status === "limit" && outcome.scope)).toEqual(["assistantDay", "assistantMonth", "assistantConcurrentTurns", "endUserDay"]);
  });

  it("is a protocol error once the Turn has started, or after any other event", async () => {
    const { conversation } = scripted([() => sse([started("t1"), limit]), () => sse([{ kind: "future.event" }, limit])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "protocolError", endedBy: "service" });
    expect(await conversation.sendMessage("Again")).toEqual({ status: "failed", reason: "protocolError", endedBy: "service" });
  });

  it("ends the chain when it answers a round's results", async () => {
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), () => sse([limit])]);
    client.registerTool("getBalance", () => 42);
    expect(await conversation.sendMessage("Balance?")).toMatchObject({ status: "limit", scope: "endUserDay" });
    expect(JSON.parse(bodies[1] ?? "")).toEqual({ toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: { status: "ok", result: 42 } }] } });
  });
});
