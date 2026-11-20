import { afterEach, describe, expect, it, vi } from "vitest";
import { gate } from "../helpers/channelHarness.js";
import { closeClients, embedClient } from "../helpers/embedHarness.js";

const library = vi.hoisted(() => ({ loaded: { opened: Promise.resolve(), open: () => undefined } as { opened: Promise<void>; open: () => void }, quoteChecks: 0 }));

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@confidentialcrabcomputing/attestation-schema", async (importOriginal) => {
  await library.loaded.opened;
  const actual = await importOriginal<typeof import("@confidentialcrabcomputing/attestation-schema")>();
  return {
    ...actual,
    loadDcapVerifyQuote: () => async () => {
      library.quoteChecks += 1;
      return { status: "UpToDate" };
    },
  };
});

afterEach(() => {
  closeClients();
  vi.useRealTimers();
});

describe("the Embed verifier's library loading past HANDSHAKE_WAIT", () => {
  it("starts no quote check once loaded, when the device slept past the deadline meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    library.loaded = gate();
    const { pins, client } = await embedClient();
    const waiting = client.openConversation("c").sendMessage("Hi");
    await vi.waitFor(() => expect(pins.requests).toHaveLength(1));
    vi.setSystemTime(Date.now() + 30_001);
    library.loaded.open();
    expect(await waiting).toEqual({ status: "failed", reason: "channelFailed" });
    expect(library.quoteChecks).toBe(0);
  });
});
