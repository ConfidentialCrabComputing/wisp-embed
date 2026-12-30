import { describe, expect, it } from "vitest";
import { isSessionTokenSourceError, SessionTokenSourceError } from "../src/client.js";
import { RequestFailed } from "../src/transport.js";
import { scripted } from "./helpers/scripted.js";

describe("SessionTokenSourceError", () => {
  it("keeps its kind and its cause, and names itself", () => {
    const cause = new Error("cookie gone");
    const error = new SessionTokenSourceError("signedOut", { cause });
    expect([error.kind, error.name, error.cause, error instanceof Error]).toEqual(["signedOut", "SessionTokenSourceError", cause, true]);
    expect(new SessionTokenSourceError("endUserChanged").kind).toBe("endUserChanged");
  });

  it("recognizes the error of another copy of the SDK by its name and kind, and nothing else", () => {
    const otherCopy = Object.assign(new Error("x"), { name: "SessionTokenSourceError", kind: "endUserChanged" });
    expect([isSessionTokenSourceError(new SessionTokenSourceError("signedOut")), isSessionTokenSourceError(otherCopy)]).toEqual([true, true]);
    const lookalikes = [Object.assign(new Error("x"), { name: "SessionTokenSourceError", kind: "expired" }), Object.assign(new Error("x"), { kind: "signedOut" }), { name: "SessionTokenSourceError", kind: "signedOut" }, undefined];
    expect(lookalikes.map((value) => isSessionTokenSourceError(value))).toEqual([false, false, false, false]);
  });

  it("refuses an unknown kind", () => {
    expect(() => new SessionTokenSourceError("expired" as "signedOut")).toThrow(RangeError);
  });

  it("is the cause of the unauthenticated failure of the request that asked for the token", async () => {
    const thrown = new SessionTokenSourceError("signedOut");
    const { client } = scripted([], () => Promise.reject(thrown));
    const failure = await client.listConversations().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RequestFailed);
    expect([(failure as RequestFailed).reason, (failure as RequestFailed).cause]).toEqual(["unauthenticated", thrown]);
  });
});
