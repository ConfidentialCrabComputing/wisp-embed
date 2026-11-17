import { describe, expect, it, vi } from "vitest";
import { mintSessionToken } from "../src/sessionTokens.js";

const apiKey = `wek_${"k".repeat(22)}_${"s".repeat(43)}`;

function answering(status: number, body: unknown) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("mintSessionToken", () => {
  it("mints with one call from the backend, sending the API key only to the service", async () => {
    const fetcher = answering(201, { token: "wst_abc", expiresAt: "2026-11-17T16:15:00.000Z", expiresIn: 900 });
    const minted = await mintSessionToken({ serviceURL: "https://embed.example/", apiKey, assistantID: "a b", endUserID: "user-42", promptVariables: { plan: "pro" }, fetch: fetcher });
    expect(minted).toEqual({ token: "wst_abc", expiresAt: "2026-11-17T16:15:00.000Z", expiresIn: 900 });
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://embed.example/v1/assistants/a%20b/session-tokens");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toEqual({ authorization: `Bearer ${apiKey}`, "content-type": "application/json" });
    expect(JSON.parse(String(init?.body))).toEqual({ endUserID: "user-42", promptVariables: { plan: "pro" } });
  });

  it("sends an empty variable map when none is given", async () => {
    const fetcher = answering(201, { token: "wst_abc", expiresIn: 900 });
    await mintSessionToken({ serviceURL: "https://embed.example", apiKey, assistantID: "a", endUserID: "user-42", fetch: fetcher });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({ endUserID: "user-42", promptVariables: {} });
  });

  it("names only the HTTP status when the service refuses, and never the key", async () => {
    const refusal = mintSessionToken({ serviceURL: "https://embed.example", apiKey, assistantID: "a", endUserID: "user-42", fetch: answering(404, { error: "assistantNotFound" }) });
    await expect(refusal).rejects.toThrow("Minting a Session Token failed with HTTP 404");
    await refusal.catch((error: unknown) => expect(String(error)).not.toContain(apiKey));
  });

  it("refuses a body that is not a Session Token", async () => {
    await expect(mintSessionToken({ serviceURL: "https://embed.example", apiKey, assistantID: "a", endUserID: "u", fetch: answering(201, { token: "" }) })).rejects.toThrow("unexpected body");
    const notJSON = vi.fn<typeof fetch>(async () => new Response("<html>", { status: 201 }));
    await expect(mintSessionToken({ serviceURL: "https://embed.example", apiKey, assistantID: "a", endUserID: "u", fetch: notJSON })).rejects.toThrow("unexpected body");
  });
});
