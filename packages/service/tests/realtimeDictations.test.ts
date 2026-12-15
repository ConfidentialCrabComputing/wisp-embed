import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { createRealtimeDictations } from "../src/realtimeDictations.js";
import { ownerOf } from "../src/realtimeOwner.js";
import type { AssistantSwitches } from "../src/realtimeOwner.js";
import type { RealtimeDictations } from "../src/realtimeDictations.js";
import { createRealtimeMemory } from "../src/realtimeMemory.js";
import { createFakeRealtime } from "./helpers/fakeRealtime.js";
import type { FakeRealtime } from "./helpers/fakeRealtime.js";

const scope = { organizationID: "o", assistantID: "a", endUserHash: randomBytes(32), endUserKey: randomBytes(32), usageGroupHash: null };
const model = { modelID: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime" };

let server: Server | undefined;
let registry: RealtimeDictations | undefined;

interface Setup {
  fake: FakeRealtime;
  registry: RealtimeDictations;
  trust: { trusted: boolean };
  holdOpening: { release: () => void; held: boolean; arrived?: boolean };
}

async function setup(openingMs?: number): Promise<Setup> {
  const fake = createFakeRealtime();
  const holdOpening: Setup["holdOpening"] = { held: false, release: () => undefined };
  server = createServer((incoming, response) => {
    if (!holdOpening.held) {
      return fake.handle(incoming, response);
    }
    holdOpening.release = () => fake.handle(incoming, response);
    holdOpening.arrived = true;
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const trust = { trusted: true };
  registry = createRealtimeDictations({
    proxy: { proxyURL: `http://127.0.0.1:${port}`, stallTimeoutMs: 1, authorization: "Bearer s", cacheKeySecret: randomBytes(32), assertProxyAttested: () => undefined, liveStreamTrusted: () => trust.trusted },
    model,
    ledger: { run: (work) => work({ query: (_text: string, values: unknown[] = []) => Promise.resolve({ rows: [{ rowID: values[4] }], rowCount: 1 }) } as unknown as pg.PoolClient), close: () => Promise.resolve() },
    memory: (onEvict) => createRealtimeMemory(1024 ** 3, onEvict),
    takeStart: () => undefined,
    openingMs,
  });
  return { fake, registry, trust, holdOpening };
}

const realtimeOn = { dictation: true, realtimeDictation: true, allowedOrigins: [] };

function request(dictationID: string, switches: AssistantSwitches = realtimeOn) {
  return { scope, dictationID, language: "fr", roomBytes: 4_096, origins: [], currentSwitches: () => Promise.resolve(switches), clerkOrganizationID: () => Promise.resolve(undefined) };
}

afterEach(async () => {
  await registry?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
});

describe("the realtime dictations of the process", () => {
  it("gives concurrent starts of one ID one opening, one socket and one acceptance", async () => {
    const { registry: dictations, fake } = await setup();
    const dictationID = randomUUID();
    const [first, second] = await Promise.all([dictations.start(request(dictationID)), dictations.start(request(dictationID))]);
    expect(first).toEqual(second);
    expect(first.kind).toBe("accepted");
    expect(fake.calls).toHaveLength(1);
  });

  it("refuses a start whose Assistant turned realtime off or went away after the Session Token read it, and frees the place", async () => {
    const { registry: dictations, fake } = await setup();
    expect(await dictations.start(request(randomUUID(), { ...realtimeOn, realtimeDictation: false }))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(await dictations.start({ ...request(randomUUID()), currentSwitches: () => Promise.resolve(undefined) })).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(fake.calls).toHaveLength(0);
    expect((await dictations.start(request(randomUUID()))).kind).toBe("accepted");
  });

  it("ends an opening that a DELETE reached first, without accepting it, and keeps its mark", async () => {
    const { registry: dictations, holdOpening } = await setup();
    holdOpening.held = true;
    const dictationID = randomUUID();
    const answer = dictations.start(request(dictationID));
    await expect.poll(() => holdOpening.arrived).toBe(true);
    expect(dictations.end(ownerOf(scope, dictationID), true)).toBeUndefined();
    holdOpening.release();
    expect(await answer).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(await dictations.start(request(dictationID))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(dictations.places.take(ownerOf(scope, dictationID).place)).toBe(true);
  });

  it("gives up an opening slower than its deadline and frees the place, yet never cuts a live dictation at that deadline", async () => {
    const { registry: dictations, holdOpening } = await setup(200);
    holdOpening.held = true;
    const slow = randomUUID();
    expect(await dictations.start(request(slow))).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
    expect(dictations.places.take(ownerOf(scope, slow).place)).toBe(true);
    dictations.places.release(ownerOf(scope, slow).place);
    holdOpening.held = false;
    const dictationID = randomUUID();
    const accepted = await dictations.start(request(dictationID));
    if (accepted.kind !== "accepted") {
      throw new Error("not accepted");
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    const stream = dictations.live({ owner: ownerOf(scope, dictationID), acceptanceID: accepted.acceptanceID, origin: undefined });
    if (typeof stream === "string") {
      throw new Error(stream);
    }
    expect(stream.chunk(0, new Uint8Array(6400))).toBe("ok");
  });

  it("gives up an opening that throws, and frees the End User for the next dictation", async () => {
    const { registry: dictations } = await setup();
    const dictationID = randomUUID();
    const throwing = { ...request(dictationID), clerkOrganizationID: () => Promise.resolve("org\nbroken") };
    expect(await dictations.start(throwing)).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
    expect((await dictations.start(request(randomUUID()))).kind).toBe("accepted");
  });

  it("keeps at most 16 marks per End User", async () => {
    const { registry: dictations } = await setup();
    const dictationIDs = Array.from({ length: 17 }, () => randomUUID());
    for (const dictationID of dictationIDs) {
      dictations.end(ownerOf(scope, dictationID), false);
    }
    expect(dictations.live({ owner: ownerOf(scope, dictationIDs[0] ?? ""), acceptanceID: "x", origin: undefined })).toBe("dictationNotFound");
    expect(await dictations.start(request(dictationIDs[1] ?? ""))).toEqual({ kind: "refused", refusal: "dictationEnded" });
  });

  it("keeps the mark it just added when the 16 older ones all hold a final text", async () => {
    const { registry: dictations } = await setup();
    const dictationIDs = Array.from({ length: 16 }, () => randomUUID());
    for (const dictationID of dictationIDs) {
      const accepted = await dictations.start(request(dictationID));
      if (accepted.kind !== "accepted") {
        throw new Error("not accepted");
      }
      const call = { owner: ownerOf(scope, dictationID), acceptanceID: accepted.acceptanceID, origin: undefined };
      const stream = dictations.live(call);
      if (typeof stream === "string") {
        throw new Error(stream);
      }
      stream.chunk(0, new Uint8Array(6400));
      stream.stop(0);
      await expect.poll(() => dictations.live(call)).toBe("dictationEnded");
    }
    const unseen = randomUUID();
    dictations.end(ownerOf(scope, unseen), false);
    expect(await dictations.start(request(unseen))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect((await dictations.start(request(dictationIDs[0] ?? ""))).kind).toBe("accepted");
    expect(await dictations.start(request(dictationIDs[1] ?? ""))).toEqual({ kind: "refused", refusal: "dictationEnded" });
  });

  it("fails live dictations once the check of wisp-proxy no longer trusts them, and on shutdown", async () => {
    const { registry: dictations, trust } = await setup();
    const dictationID = randomUUID();
    const accepted = await dictations.start(request(dictationID));
    if (accepted.kind !== "accepted") {
      throw new Error("not accepted");
    }
    trust.trusted = false;
    dictations.tick();
    const call = { owner: ownerOf(scope, dictationID), acceptanceID: accepted.acceptanceID, origin: undefined };
    expect(dictations.live(call)).toBe("dictationEnded");
    trust.trusted = true;
    const next = await dictations.start(request(randomUUID()));
    expect(next.kind).toBe("accepted");
    await dictations.close();
    expect(await dictations.start(request(randomUUID()))).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
  });

  it("leaves a newer opening of the same ID alone when an older one settles after its mark was dropped", async () => {
    const { registry: dictations, holdOpening } = await setup();
    holdOpening.held = true;
    const dictationID = randomUUID();
    const older = dictations.start(request(dictationID));
    await expect.poll(() => holdOpening.arrived).toBe(true);
    dictations.end(ownerOf(scope, dictationID), false);
    for (let mark = 0; mark < 16; mark += 1) {
      dictations.end(ownerOf(scope, randomUUID()), false);
    }
    void dictations.start(request(dictationID));
    expect(await older).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(dictations.places.has(ownerOf(scope, dictationID).place)).toBe(true);
  });

  it("frees the End User's place of an opening that the shutdown stops", async () => {
    const { registry: dictations, holdOpening } = await setup();
    holdOpening.held = true;
    const dictationID = randomUUID();
    const answer = dictations.start(request(dictationID));
    await expect.poll(() => holdOpening.arrived).toBe(true);
    await dictations.close();
    expect(await answer).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
    expect(dictations.places.take(ownerOf(scope, dictationID).place)).toBe(true);
  });

  it("refuses a call from an origin the Assistant did not allow at the start", async () => {
    const { registry: dictations } = await setup();
    const dictationID = randomUUID();
    const accepted = await dictations.start({ ...request(dictationID, { ...realtimeOn, allowedOrigins: ["https://app.example"] }), origins: ["https://app.example"] });
    if (accepted.kind !== "accepted") {
      throw new Error("not accepted");
    }
    expect(dictations.live({ owner: ownerOf(scope, dictationID), acceptanceID: accepted.acceptanceID, origin: "https://other.example" })).toBe("originNotAllowed");
    expect(typeof dictations.live({ owner: ownerOf(scope, dictationID), acceptanceID: accepted.acceptanceID, origin: "https://app.example" })).toBe("object");
  });
});
