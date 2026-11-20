import { afterEach, describe, expect, it, vi } from "vitest";
import { attestingEnclave, pinsAnswer, testPins } from "../../sdk/tests/helpers/embedHarness.js";
import { eventStream } from "../../sdk/tests/helpers/fakeEnclave.js";
import { createServerClient } from "../src/serverClient.js";
import type { ServerClient } from "../src/serverClient.js";

vi.mock("../../sdk/src/embedPins.js", async () => (await import("../../sdk/tests/helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@confidentialcrabcomputing/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@confidentialcrabcomputing/attestation-schema")>();
  return { ...actual, loadDcapVerifyQuote: () => async () => ({ status: "UpToDate" }) };
});

const apiKey = `wek_${"k".repeat(22)}_${"s".repeat(43)}`;
const opened: ServerClient[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.close();
  }
});

async function attestedServer() {
  const { enclave, pins } = await attestingEnclave();
  const client = createServerClient({ serviceURL: "https://embed.example", apiKey, fetch: pins.fetch });
  opened.push(client);
  enclave.tunnels.push(async (call) => eventStream((await call.frames({ status: 201, body: JSON.stringify({ token: "wst_minted", expiresIn: 900 }) })).join("")));
  return { enclave, pins, client };
}

describe("the server client with the built-in verification", () => {
  it("verifies the enclave before minting through it, and sends no Origin, credential or other header outside", async () => {
    const { enclave, pins, client } = await attestedServer();
    expect(await client.mintSessionToken({ assistantID: "a", endUserID: "u" })).toEqual({ token: "wst_minted", expiresIn: 900 });
    expect([client.status, enclave.handshakeCount(), pins.requests.length]).toEqual(["active", 1, 1]);
    for (const request of enclave.requests) {
      expect([Object.keys(request.headers), request.credentials, request.referrerPolicy]).toEqual([["content-type"], "omit", "no-referrer"]);
    }
    expect(JSON.stringify(enclave.requests.map((request) => request.headers))).not.toContain(apiKey);
  });

  it("stops for good on a failed verification, minting nothing, while a new instance verifies again", async () => {
    const { enclave, pins, client } = await attestedServer();
    pins.answers.push(await pinsAnswer([{ ...(await testPins()), composeHash: "00".repeat(32) }]));
    await expect(client.mintSessionToken({ assistantID: "a", endUserID: "u" })).rejects.toMatchObject({ name: "MintFailed", failure: { failure: "attestationFailed" } });
    await expect(client.mintSessionToken({ assistantID: "a", endUserID: "u" })).rejects.toMatchObject({ failure: { failure: "attestationFailed" } });
    expect([client.status, enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual(["attestationFailed", 1, 0]);
    const fresh = await attestedServer();
    expect(await fresh.client.mintSessionToken({ assistantID: "a", endUserID: "u" })).toMatchObject({ token: "wst_minted" });
  });
});
