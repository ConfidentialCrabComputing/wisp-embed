import { describe, expect, it } from "vitest";
import { toB64u } from "../src/channelBytes.js";
import { enrolledKeyName, enrollmentAnswerSchema, enrollmentMessage, enrollmentPublicKeySchema, enrollmentRequestSchema, isWithinEnrollmentWindow } from "../src/enrollment.js";

const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const requestID = new Uint8Array(32).map((_, index) => index);

function hexOf(text: string): string {
  return Buffer.from(text, "utf8").toString("hex");
}

function field(hex: string): string {
  return (hex.length / 2).toString(16).padStart(8, "0") + hex;
}

function validRequest(overrides: Record<string, unknown> = {}) {
  return {
    organizationID,
    requestID: toB64u(requestID),
    timestamp: 1_700_000_000,
    signature: toB64u(new Uint8Array(64)),
    ...overrides,
  };
}

describe("the enrollment message", () => {
  it("length-prefixes the purpose, Organization ID, request ID bytes, decimal timestamp and name, each with a big-endian u32", () => {
    const head = field(hexOf("wisp-embed/enrollment/v1")) + field(hexOf(organizationID)) + field(Buffer.from(requestID).toString("hex")) + field(hexOf("1700000000"));
    expect(head.slice(0, 8)).toBe("00000018");
    expect(Buffer.from(enrollmentMessage(organizationID, requestID, 1_700_000_000, "backend")).toString("hex")).toBe(head + field(hexOf("backend")));
    expect(Buffer.from(enrollmentMessage(organizationID, requestID, 1_700_000_000, "")).toString("hex")).toBe(`${head}00000000`);
  });

  it("matches the fixed vector", () => {
    expect(Buffer.from(enrollmentMessage(organizationID, requestID, 1_700_000_000, "backend")).toString("hex")).toBe(
      "00000018776973702d656d6265642f656e726f6c6c6d656e742f76310000002430663866616435622d643963622d343639662d613136352d37303836373732383935306500000020000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f0000000a31373030303030303030000000076261636b656e64",
    );
  });
});

describe("the enrollment contract", () => {
  it("accepts a well-formed request and refuses wrong sizes, an uppercase id, a fractional time, an extra field and a NUL in the name", () => {
    expect(enrollmentRequestSchema.safeParse(validRequest({ name: "backend" })).success).toBe(true);
    for (const overrides of [
      { requestID: toB64u(new Uint8Array(31)) },
      { signature: toB64u(new Uint8Array(63)) },
      { organizationID: organizationID.toUpperCase() },
      { timestamp: 1.5 },
      { timestamp: -1 },
      { extra: true },
      { name: "" },
      { name: "a\u0000b" },
      { name: "x".repeat(81) },
    ]) {
      expect(enrollmentRequestSchema.safeParse(validRequest(overrides)).success, JSON.stringify(overrides)).toBe(false);
    }
    expect(enrollmentPublicKeySchema.safeParse(toB64u(new Uint8Array(32))).success).toBe(true);
    expect(enrollmentPublicKeySchema.safeParse(`${toB64u(new Uint8Array(32))}=`).success).toBe(false);
  });

  it("accepts only a full-access key in the answer", () => {
    const apiKey = {
      keyID: "k",
      name: "enrollment x",
      assistantIDs: null,
      createdAt: "2026-11-24T00:00:00.000Z",
      lastUsedAt: null,
      key: "wek_abc",
    };
    expect(enrollmentAnswerSchema.safeParse({ organizationID, apiKey }).success).toBe(true);
    expect(
      enrollmentAnswerSchema.safeParse({
        organizationID,
        apiKey: { ...apiKey, assistantIDs: [organizationID] },
      }).success,
    ).toBe(false);
  });

  it("names the key after the request ID, so a lost answer's key can be found", () => {
    expect(enrolledKeyName("ABCDEFGHIJKLMNOPQRSTUVWXYZ", undefined)).toBe("enrollment ABCDEFGHIJKLMNOP");
    expect(enrolledKeyName("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "backend")).toBe("backend ABCDEFGHIJKLMNOP");
  });

  it("accepts a timestamp at most 300 seconds from now, in both directions", () => {
    const now = 1_700_000_000;
    expect([-301, -300, 0, 300, 301].map((offset) => isWithinEnrollmentWindow(now + offset, now))).toEqual([false, true, true, true, false]);
  });
});
