import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { conversationScope } from "../src/entryCodec.js";
import { apiKeyNameData, assistantDocumentData, entryData, organizationNameData, titleData } from "../src/recordData.js";
import { createKeyring } from "../src/rootKey.js";
import { open, openJSON, openText, seal, sealText, StoredDataIntegrityError } from "../src/sealedBox.js";
import { vectorAPIKeyID, vectorAssistantID, vectorConversationID, vectorEndUserID, vectorOrganizationID, vectorOrganizationKey, vectorRoot, vectorSequence } from "./helpers/vectors.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});

const key = Buffer.from(vectorOrganizationKey, "hex");
const documentData = assistantDocumentData(vectorOrganizationID, vectorAssistantID);
const plaintext = Buffer.from('{"name":"Inflow"}');
const sealedVector = "01000102030405060708090a0b3a6d7dd79d370fe4b2f3b10f237d545da45e76337c32a128d725668ba3594ca234";

function expectRefused(attempt: () => unknown): void {
  expect(attempt).toThrow(StoredDataIntegrityError);
  expect(attempt).toThrow("Stored data failed its integrity check");
}

describe("the sealed box", () => {
  it("binds the format version, purpose and identity of every record into frozen associated data", () => {
    const label = "0000001b776973702d656d6265642f73746f7265642d7265636f72642f76310000000101";
    const organization = "0000002436663163346232652d386433612d346635622d396337652d316132623363346435653666";
    const assistant = "0000002433643263316230612d396538662d346137622d386336642d356534663361326231633064";
    const endUser = "00000020acafb3b2f080f0e7697f0967b712c4b817b3e2ae307e1f09901f15553e2a31f6";
    const conversation = "0000002461316232633364342d653566362d346137622d386339642d306531663261336234633564";
    const scope = conversationScope(createKeyring(vectorRoot), { organizationID: vectorOrganizationID, assistantID: vectorAssistantID, endUserID: vectorEndUserID });
    const context = { ...scope, conversationID: vectorConversationID, sequence: vectorSequence };
    expect(entryData(context).toString("hex")).toBe(`${label}00000011636f6e766572736174696f6e456e747279${organization}${assistant}${endUser}${conversation}0000000133`);
    expect(titleData(context).toString("hex")).toBe(`${label}00000011636f6e766572736174696f6e5469746c65${organization}${assistant}${endUser}${conversation}`);
    expect(documentData.toString("hex")).toBe(`${label}00000011617373697374616e74446f63756d656e74${organization}${assistant}`);
    expect(organizationNameData(vectorOrganizationID).toString("hex")).toBe(`${label}000000106f7267616e697a6174696f6e4e616d65${organization}`);
    expect(apiKeyNameData(vectorOrganizationID, vectorAPIKeyID).toString("hex")).toBe(`${label}0000000a6170694b65794e616d65${organization}00000016${"41".repeat(22)}`);
  });

  it("writes version | nonce | tag | ciphertext exactly as the frozen vector, and reads the vector back", () => {
    vi.mocked(randomBytes).mockImplementationOnce(() => Buffer.from(Array.from({ length: 12 }, (_, index) => index)));
    expect(seal(key, plaintext, documentData).toString("hex")).toBe(sealedVector);
    expect(open(key, Buffer.from(sealedVector, "hex"), documentData)).toEqual(plaintext);
  });

  it("round-trips binary and empty plaintext, and never seals the same plaintext twice the same way", () => {
    const binary = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    expect(open(key, seal(key, binary, documentData), documentData)).toEqual(binary);
    expect(open(key, seal(key, Buffer.alloc(0), documentData), documentData)).toEqual(Buffer.alloc(0));
    const first = seal(key, plaintext, documentData);
    const second = seal(key, plaintext, documentData);
    expect(first).not.toEqual(second);
    expect([open(key, first, documentData), open(key, second, documentData)]).toEqual([plaintext, plaintext]);
  });

  it("refuses every flipped bit, truncation, extension and unknown version without revealing anything", () => {
    const sealed = Buffer.from(sealedVector, "hex");
    for (let index = 0; index < sealed.length; index += 1) {
      const flipped = Buffer.from(sealed);
      flipped[index] = (flipped[index] ?? 0) ^ 0x01;
      expectRefused(() => open(key, flipped, documentData));
    }
    for (let length = 0; length < sealed.length; length += 1) {
      expectRefused(() => open(key, sealed.subarray(0, length), documentData));
    }
    expectRefused(() => open(key, Buffer.concat([sealed, Buffer.from([0])]), documentData));
    for (const version of [0, 2, 255]) {
      expectRefused(() => open(key, Buffer.concat([Buffer.from([version]), sealed.subarray(1)]), documentData));
    }
  });

  it("refuses another key, another root's key, another purpose and another identity", () => {
    const sealed = Buffer.from(sealedVector, "hex");
    expectRefused(() => open(randomBytes(32), sealed, documentData));
    expectRefused(() => open(createKeyring(Buffer.alloc(32, 9)).organizationKey(vectorOrganizationID), sealed, documentData));
    expect(createKeyring(vectorRoot).organizationKey(vectorOrganizationID)).toEqual(key);
    expectRefused(() => open(key, sealed, organizationNameData(vectorOrganizationID)));
    expectRefused(() => open(key, sealed, apiKeyNameData(vectorOrganizationID, vectorAssistantID)));
    expectRefused(() => open(key, sealed, assistantDocumentData(vectorAssistantID, vectorOrganizationID)));
  });

  it("refuses authentic plaintext that is not UTF-8, not JSON or not of the expected shape", () => {
    const schema = z.strictObject({ name: z.string() });
    expect(openJSON(key, Buffer.from(sealedVector, "hex"), documentData, schema)).toEqual({ name: "Inflow" });
    expect(openText(key, sealText(key, "Hé", documentData), documentData)).toBe("Hé");
    expect(openText(key, sealText(key, "\uFEFFAcme", documentData), documentData)).toBe("\uFEFFAcme");
    expectRefused(() => openText(key, seal(key, Buffer.from([0xc3, 0x28]), documentData), documentData));
    expectRefused(() => openJSON(key, sealText(key, "{not json", documentData), documentData, schema));
    expectRefused(() => openJSON(key, sealText(key, '{"name":1}', documentData), documentData, schema));
    expectRefused(() => openJSON(key, sealText(key, '{"name":"Inflow","extra":true}', documentData), documentData, schema));
  });
});
