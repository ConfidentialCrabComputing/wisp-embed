import { describe, expect, it } from "vitest";
import { readStaffPass, staffPassSeconds, writeStaffPass } from "../src/backOfficeKey.js";
import type { StaffPass } from "../src/backOfficeKey.js";
import { toB64u } from "../src/channelBytes.js";

const pass: StaffPass = { v: 1, passID: toB64u(new Uint8Array(32)), keyID: "0f8fad5b-d9cb-469f-a165-70867728950e", assistantID: "7c9e6679-7425-40de-944b-e07fc1f90ae7", endUserID: "staff-1", issuedAt: 1000, expiresAt: 1060 };
const signature = () => new Uint8Array(64);
const raw = (value: unknown) => `wsp_${toB64u(new TextEncoder().encode(JSON.stringify(value)))}.${toB64u(new Uint8Array(64))}`;

describe("a Staff Pass", () => {
  it("is read back with the exact bytes that were signed", async () => {
    let signed = new Uint8Array(0);
    const text = await writeStaffPass(pass, (message) => {
      signed = message;
      return signature();
    });
    expect(readStaffPass(text)).toEqual({ pass, message: signed, signature: toB64u(signature()) });
  });

  it("is refused when it lasts too long, says more than it should or is not one", () => {
    expect(readStaffPass(raw(pass))?.pass).toEqual(pass);
    for (const changes of [{ expiresAt: pass.issuedAt + staffPassSeconds + 1 }, { expiresAt: pass.issuedAt }, { v: 2 }, { passID: "short" }, { role: "owner" }, { endUserID: "" }, { endUserID: "\uD800" }]) {
      expect(readStaffPass(raw({ ...pass, ...changes })), JSON.stringify(changes)).toBeUndefined();
    }
    for (const text of ["", "wsp_", "wst_abc.def", raw(pass).slice(0, -4), `${raw(pass)}.more`, `wsp_${"a".repeat(5000)}.b`]) {
      expect(readStaffPass(text)).toBeUndefined();
    }
  });
});
