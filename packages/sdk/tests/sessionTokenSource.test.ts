import { describe, expect, it } from "vitest";
import { SessionTokenSourceError } from "../src/client.js";
import { RequestFailed } from "../src/transport.js";
import { scripted } from "./helpers/scripted.js";

describe("SessionTokenSourceError", () => {
  it("keeps its kind and its cause, and names itself", () => {
    const cause = new Error("cookie gone");
    const error = new SessionTokenSourceError("signedOut", { cause });
    expect([error.kind, error.name, error.cause, error instanceof Error]).toEqual(["signedOut", "SessionTokenSourceError", cause, true]);
    expect(new SessionTokenSourceError("endUserChanged").kind).toBe("endUserChanged");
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
