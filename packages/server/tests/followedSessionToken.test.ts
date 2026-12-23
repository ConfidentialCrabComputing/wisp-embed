import { describe, expect, it, vi } from "vitest";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import { answerFollowedSessionTokenRequest } from "../examples/guideBackend.js";

function serverMinting() {
  const mintSessionToken = vi.fn(async () => ({ token: "wst_test", expiresIn: 900, expiresAt: "2026-12-23T12:15:00.000Z" }));
  return { server: { mintSessionToken } as unknown as ServerClient, mintSessionToken };
}

function requestExpecting(endUserID: string | undefined): Request {
  const headers = new Headers();
  if (endUserID !== undefined) {
    headers.set("x-expected-end-user-id", endUserID);
  }
  return new Request("https://example.com/api/wisp/session-token", { method: "POST", headers });
}

describe("the Session Token route that follows the signed-in End User", () => {
  const endUser = { userID: "u1", firstName: "Ada" };

  it("answers 401 without a signed-in End User, and mints nothing", async () => {
    const { server, mintSessionToken } = serverMinting();
    expect((await answerFollowedSessionTokenRequest(server, "a", undefined, requestExpecting("u1"))).status).toBe(401);
    expect(mintSessionToken).not.toHaveBeenCalled();
  });

  it("answers 409 when the page expects another End User, and mints nothing", async () => {
    const { server, mintSessionToken } = serverMinting();
    expect((await answerFollowedSessionTokenRequest(server, "a", endUser, requestExpecting("u2"))).status).toBe(409);
    expect(mintSessionToken).not.toHaveBeenCalled();
  });

  it("mints as before for a page that sends no expected End User yet", async () => {
    const { server, mintSessionToken } = serverMinting();
    expect((await answerFollowedSessionTokenRequest(server, "a", endUser, requestExpecting(undefined))).status).toBe(200);
    expect(mintSessionToken).toHaveBeenCalledTimes(1);
  });

  it("compares the encoded End User ID that the page sends", async () => {
    const { server, mintSessionToken } = serverMinting();
    const answer = await answerFollowedSessionTokenRequest(server, "a", { userID: "用户42", firstName: "Li" }, requestExpecting(encodeURIComponent("用户42")));
    expect([answer.status, mintSessionToken.mock.calls.length]).toEqual([200, 1]);
  });

  it("mints for the signed-in End User when the page expects that End User", async () => {
    const { server, mintSessionToken } = serverMinting();
    const answer = await answerFollowedSessionTokenRequest(server, "a", endUser, requestExpecting("u1"));
    expect([answer.status, answer.headers.get("cache-control"), await answer.json()]).toEqual([200, "no-store", { token: "wst_test", expiresIn: 900, expiresAt: "2026-12-23T12:15:00.000Z" }]);
    expect(mintSessionToken.mock.calls).toEqual([[{ assistantID: "a", endUserID: "u1", promptVariables: { firstName: "Ada" } }]]);
  });
});
