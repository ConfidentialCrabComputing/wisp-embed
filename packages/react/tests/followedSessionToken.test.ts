import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import { sessionTokenSourceFor } from "../examples/guidePanels.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answering(response: Response) {
  const fetchSpy = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

describe("the token source of the guide that follows the signed-in End User", () => {
  it("sends the End User ID the page expects, and returns the token", async () => {
    const fetchSpy = answering(Response.json({ token: "wst_test", expiresIn: 900 }));
    expect(await sessionTokenSourceFor("u1")()).toEqual({ token: "wst_test", expiresIn: 900 });
    expect(fetchSpy.mock.calls).toEqual([["/api/wisp/session-token", { method: "POST", credentials: "same-origin", headers: { "x-expected-end-user-id": "u1" } }]]);
  });

  it("encodes an End User ID that a header cannot carry as it is", async () => {
    const fetchSpy = answering(Response.json({ token: "wst_test", expiresIn: 900 }));
    await sessionTokenSourceFor("用户42")();
    expect(fetchSpy.mock.calls).toEqual([["/api/wisp/session-token", { method: "POST", credentials: "same-origin", headers: { "x-expected-end-user-id": "%E7%94%A8%E6%88%B742" } }]]);
  });

  it("throws signedOut on 401 and endUserChanged on 409", async () => {
    answering(new Response(null, { status: 401 }));
    await expect(sessionTokenSourceFor("u1")()).rejects.toMatchObject({ name: "SessionTokenSourceError", kind: "signedOut" });
    answering(new Response(null, { status: 409 }));
    const changed = await sessionTokenSourceFor("u1")().catch((error: unknown) => error);
    expect([changed instanceof SessionTokenSourceError, (changed as SessionTokenSourceError).kind]).toEqual([true, "endUserChanged"]);
  });

  it("throws a plain error for another failure", async () => {
    answering(new Response(null, { status: 500 }));
    const failure = await sessionTokenSourceFor("u1")().catch((error: unknown) => error);
    expect([failure instanceof SessionTokenSourceError, (failure as Error).message]).toEqual([false, "Session Token request failed with HTTP 500"]);
  });
});
