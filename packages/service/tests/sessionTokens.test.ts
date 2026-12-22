import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sealSessionToken, sessionTokenPurpose, verifySessionToken } from "../src/sessionTokens.js";

const key = randomBytes(32);
const now = 1_794_920_000;
const subject = {
  organizationID: "6f1c9a52-6c5e-4f55-9a47-2c3b0f2a9d11",
  assistantID: "0b6f5f4e-1d1c-4a51-8e0f-3a9a3b1e2c01",
  endUserID: "end-user-42",
  promptVariables: { plan: "pro" },
};

function seal(sealingKey: Buffer, plaintext: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealingKey, nonce);
  cipher.setAAD(Buffer.concat([Buffer.from("wst_"), Buffer.from([1]), Buffer.from(sessionTokenPurpose)]));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `wst_${Buffer.concat([Buffer.from([1]), nonce, ciphertext, cipher.getAuthTag()]).toString("base64url")}`;
}

function flip(token: string, byteIndex: number): string {
  const sealed = Buffer.from(token.slice(4), "base64url");
  sealed[byteIndex] = (sealed[byteIndex] ?? 0) ^ 1;
  return `wst_${sealed.toString("base64url")}`;
}

describe("Session Tokens", () => {
  it("round-trips the claims of one End User of one Assistant for 15 minutes, without exposing them", () => {
    const minted = sealSessionToken(key, subject, now);
    expect(minted.expiresIn).toBe(900);
    expect(minted.expiresAt.getTime()).toBe((now + 900) * 1000);
    expect(minted.token).not.toContain("end-user-42");
    expect(Buffer.from(minted.token.slice(4), "base64url").toString("latin1")).not.toContain("end-user-42");
    expect(verifySessionToken(key, minted.token, now + 899)).toEqual({ state: "valid", claims: { ...subject, issuedAt: now, expiresAt: now + 900 } });
    expect(sealSessionToken(key, subject, now).token).not.toBe(minted.token);
  });

  it("carries a usage group sealed when one is given, and leaves it out otherwise", () => {
    const grouped = sealSessionToken(key, { ...subject, usageGroupID: "cabinet-7" }, now);
    expect(Buffer.from(grouped.token.slice(4), "base64url").toString("latin1")).not.toContain("cabinet-7");
    expect(verifySessionToken(key, grouped.token, now)).toEqual({ state: "valid", claims: { ...subject, usageGroupID: "cabinet-7", issuedAt: now, expiresAt: now + 900 } });
    const ungrouped = verifySessionToken(key, sealSessionToken(key, subject, now).token, now);
    expect(ungrouped.state === "valid" && "usageGroupID" in ungrouped.claims).toBe(false);
  });

  it("carries a Browser Key sealed when one is given, and leaves it out otherwise", () => {
    const browserKey = "BCYe-9NVDPBo7wE-1zZroy9db-VXtLKrzoreWMuhaKVeF4igsppWpqvsQITAyWvT3LymtQfzXb6p6YVwhHnYvck";
    const keyed = sealSessionToken(key, { ...subject, promptVariables: {}, browserKey }, now);
    expect(keyed.token).not.toContain(browserKey);
    expect(verifySessionToken(key, keyed.token, now)).toEqual({ state: "valid", claims: { ...subject, promptVariables: {}, browserKey, issuedAt: now, expiresAt: now + 900 } });
    const unkeyed = verifySessionToken(key, sealSessionToken(key, subject, now).token, now);
    expect(unkeyed.state === "valid" && "browserKey" in unkeyed.claims).toBe(false);
  });

  it("tells an expired token apart for five minutes, then calls it stale", () => {
    const { token } = sealSessionToken(key, subject, now);
    expect(verifySessionToken(key, token, now + 900).state).toBe("expired");
    expect(verifySessionToken(key, token, now + 1200).state).toBe("expired");
    expect(verifySessionToken(key, token, now + 1201).state).toBe("stale");
    expect(verifySessionToken(key, token, now - 61).state).toBe("invalid");
    expect(verifySessionToken(key, token, now - 60).state).toBe("valid");
  });

  it("refuses a token under another key or with any part tampered", () => {
    const { token } = sealSessionToken(key, subject, now);
    const sealedLength = Buffer.from(token.slice(4), "base64url").length;
    const forgeries = [
      sealSessionToken(randomBytes(32), subject, now).token,
      flip(token, 0),
      flip(token, 5),
      flip(token, 20),
      flip(token, sealedLength - 1),
      `wsx_${token.slice(4)}`,
      `${token}=`,
      token.slice(0, 40),
      "wst_",
      "",
      `wek_${"k".repeat(22)}_${"s".repeat(43)}`,
      `wst_${"A".repeat(17_000)}`,
    ];
    for (const forged of forgeries) {
      expect(verifySessionToken(key, forged, now), forged.slice(0, 30)).toEqual({ state: "invalid" });
    }
  });

  it("refuses authentic ciphertext whose claims break the token's rules", () => {
    const claims = { ...subject, issuedAt: now, expiresAt: now + 900 };
    const broken = [
      seal(key, "not json"),
      seal(key, JSON.stringify({ ...claims, expiresAt: now + 3600 })),
      seal(key, JSON.stringify({ ...claims, issuedAt: now + 0.5, expiresAt: now + 900.5 })),
      seal(key, JSON.stringify({ ...claims, endUserID: "" })),
      seal(key, JSON.stringify({ ...claims, usageGroupID: "" })),
      seal(key, JSON.stringify({ ...claims, usageGroupID: 7 })),
      seal(key, JSON.stringify({ ...claims, extra: true })),
      seal(key, JSON.stringify({ ...claims, assistantID: "not-a-uuid" })),
    ];
    expect(verifySessionToken(key, seal(key, JSON.stringify(claims)), now).state).toBe("valid");
    for (const token of broken) {
      expect(verifySessionToken(key, token, now)).toEqual({ state: "invalid" });
    }
  });
});
