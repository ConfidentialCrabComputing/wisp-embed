import { describe, expect, it } from "vitest";
import { sessionTokenPath, sessionTokenSchema } from "../src/sessionToken.js";

describe("session token contract", () => {
  it("needs a token and a positive whole lifetime in seconds", () => {
    expect(sessionTokenSchema.parse({ token: "wst_x", expiresAt: "2026-11-17T16:00:00.000Z", expiresIn: 900 })).toEqual({ token: "wst_x", expiresAt: "2026-11-17T16:00:00.000Z", expiresIn: 900 });
    expect(sessionTokenSchema.safeParse({ token: "wst_x", expiresIn: 0 }).success).toBe(false);
    expect(sessionTokenSchema.safeParse({ token: "", expiresIn: 900 }).success).toBe(false);
    expect(sessionTokenSchema.safeParse({ token: "wst_x", expiresIn: 1.5 }).success).toBe(false);
  });

  it("encodes the Assistant id in the minting path", () => {
    expect(sessionTokenPath("a/b")).toBe("/v1/assistants/a%2Fb/session-tokens");
  });
});
