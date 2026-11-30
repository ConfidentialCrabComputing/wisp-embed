import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { dstackQuoteSource } from "../../src/quoteSource.js";
import { startHarness } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { postHandshake } from "../helpers/fakeEnclave.js";
import { generateChannelKeyPair } from "@usewisp/embed-protocol/channelKeys";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";

const quoteHex = "0400020081000000".padEnd(1300, "c3");
const eventLog = '[{"imr":3,"event":"compose-hash"}]';
const tcbInfo = { mrtd: "00", rtmr0: "00", rtmr1: "00", rtmr2: "00", rtmr3: "00", app_compose: '{"runner":"docker-compose"}', event_log: [], compose_hash: "11".repeat(32) };

let server: Server | undefined;
let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

async function fakeGuestAgent(requests: { path: string; body: string }[]): Promise<string> {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => {
      requests.push({ path: request.url ?? "", body });
      if (request.url === "/GetQuote") {
        let prefix = "";
        if (requests.filter((seen) => seen.path === "/GetQuote").length === 1) {
          prefix = "0x";
        }
        response.end(JSON.stringify({ quote: `${prefix}${quoteHex}`, event_log: eventLog }));
        return;
      }
      response.end(JSON.stringify({ app_id: "app", instance_id: "instance", compose_hash: "22".repeat(32), tcb_info: JSON.stringify(tcbInfo) }));
    });
  });
  const listening = server;
  await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
}

describe("the dstack quote source", () => {
  it("asks the guest agent for a quote over the report data and keeps the proxy's encodings", async () => {
    const requests: { path: string; body: string }[] = [];
    const source = dstackQuoteSource(await fakeGuestAgent(requests));
    const reportData = Uint8Array.from({ length: 64 }, (_, index) => index);
    const attestation = await source.quote(reportData);
    expect(attestation).toEqual({
      quote: Buffer.from(quoteHex, "hex").toString("base64"),
      eventLog: Buffer.from(eventLog, "utf8").toString("base64"),
      info: { composeHash: "22".repeat(32), appCompose: '{"runner":"docker-compose"}' },
    });
    const quoteRequest = requests.find((request) => request.path === "/GetQuote");
    expect(JSON.parse(quoteRequest?.body ?? "{}")).toEqual({ report_data: Buffer.from(reportData).toString("hex") });
    expect((await source.quote(reportData)).quote).toBe(attestation.quote);
  });

  it("fails when there is no guest agent, which the handshake answers as attestation_unavailable", async () => {
    const source = dstackQuoteSource("/nonexistent/dstack.sock");
    await expect(source.quote(new Uint8Array(64))).rejects.toThrow();
    harness = await startHarness({ quotes: Object.assign(source, { requested: [], failing: false, hold: () => undefined }) });
    const pair = await generateChannelKeyPair();
    const response = await postHandshake(harness.url, JSON.stringify({ v: 1, nonce: toB64u(new Uint8Array(32)), client_key: toB64u(pair.publicKey) }));
    expect([response.status, await response.json()]).toEqual([503, { error: "attestation_unavailable" }]);
  });
});
