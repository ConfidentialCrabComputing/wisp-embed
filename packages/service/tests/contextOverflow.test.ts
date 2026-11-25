import { describe, expect, it } from "vitest";
import { isContextOverflow } from "../src/contextOverflow.js";

const metadata = 'event: metadata\ndata: {"resolved_provider":"redpill","resolved_model":"qwen3-8-27b","context_length":262144}\n\n';

function refusal(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

describe("a context overflow refusal", () => {
  it("is a 400 whose body, after the proxy's metadata frame, holds the phrase wisp-proxy recognizes", async () => {
    const bodies = [
      `${metadata}{"error":{"message":"This model's maximum context length is 262144 tokens. However, you requested 300000 tokens."}}`,
      `${metadata}{"error":"Input length (175218) exceeds model's maximum context length (131072)."}`,
      "Context length exceeded",
    ];
    for (const body of bodies) {
      expect(await isContextOverflow(refusal(400, body)), body).toBe(true);
    }
  });

  it("is not another 400, the same words on another status, an empty body, or words past the first 64 KB", async () => {
    expect(await isContextOverflow(refusal(400, `${metadata}{"error":{"message":"max_tokens must be at least 1"}}`))).toBe(false);
    expect(await isContextOverflow(refusal(413, "maximum context length"))).toBe(false);
    expect(await isContextOverflow(refusal(500, "maximum context length"))).toBe(false);
    expect(await isContextOverflow(new Response(null, { status: 400 }))).toBe(false);
    expect(await isContextOverflow(refusal(400, `${"x".repeat(70 * 1024)} maximum context length`))).toBe(false);
  });

  it("is not a body that breaks while it is read", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode("maximum con"));
        controller.error(new Error("reset"));
      },
    });
    expect(await isContextOverflow(new Response(broken, { status: 400 }))).toBe(false);
  });
});
