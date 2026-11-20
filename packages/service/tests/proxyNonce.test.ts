import { describe, expect, it } from "vitest";
import { proxyNonce } from "../src/proxyNonce.js";

describe("proxyNonce", () => {
  it("is 32 random bytes in lowercase hex, fresh on every call", () => {
    const nonces = new Set(Array.from({ length: 16 }, () => proxyNonce()));
    expect(nonces.size).toBe(16);
    for (const nonce of nonces) {
      expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
