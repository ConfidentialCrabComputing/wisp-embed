import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dstackQuoteSource } from "../../src/quoteSource.js";

function simulatorSocket(): string | undefined {
  const configured = process.env.DSTACK_SIMULATOR_ENDPOINT;
  if (configured?.startsWith("/") && existsSync(configured)) {
    return configured;
  }
  const base = join(homedir(), ".phala-cloud", "simulator");
  if (!existsSync(base)) {
    return undefined;
  }
  return readdirSync(base)
    .map((version) => join(base, version, "dstack.sock"))
    .find((socket) => existsSync(socket));
}

const socket = simulatorSocket();

describe.skipIf(socket === undefined)("the dstack quote source against the dstack simulator (opt-in: npx phala simulator start)", () => {
  it("binds the report data at byte 568 and returns the proxy's encodings without tcb_info", async () => {
    const reportData = Uint8Array.from({ length: 64 }, (_, index) => index);
    const attestation = await dstackQuoteSource(socket).quote(reportData);
    const quote = Buffer.from(attestation.quote, "base64");
    expect([...quote.subarray(568, 632)]).toEqual([...reportData]);
    expect(Array.isArray(JSON.parse(Buffer.from(attestation.eventLog, "base64").toString("utf8")))).toBe(true);
    expect(Object.keys(attestation.info).sort()).toEqual(["appCompose", "composeHash"]);
    expect(attestation.info.composeHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
