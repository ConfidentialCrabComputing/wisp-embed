import { afterEach, describe, expect, it, vi } from "vitest";
import { embedVerifier } from "../../src/verifyHandshake.js";
import { closeClients, embedClient } from "../helpers/embedHarness.js";
import { hang } from "../helpers/fakeEnclave.js";
import { recordedEvidence } from "../helpers/recordedAttestation.js";

const library = vi.hoisted(() => ({ imports: 0 }));

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@usewisp/attestation-schema", async (importOriginal) => {
  library.imports += 1;
  if (library.imports === 1) {
    throw new TypeError("Failed to fetch dynamically imported module");
  }
  return importOriginal();
});

afterEach(() => {
  closeClients();
});

describe("the Embed verifier's library", () => {
  it("not importing is a handshake that did not complete, which aborts the pins request still pending; the next handshake imports it again", async () => {
    const { pins, client } = await embedClient();
    pins.answers.push((request) => hang(request.init?.signal ?? new AbortController().signal));
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "channelFailed", endedBy: "transport" });
    expect([library.imports, pins.requests.length, pins.requests[0]?.init?.signal?.aborted]).toEqual([1, 1, true]);
    const fetched = vi.fn<typeof fetch>(async () => new Response("{}"));
    expect(await embedVerifier(fetched).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
    expect([library.imports, fetched.mock.calls.length]).toEqual([2, 1]);
  });
});
