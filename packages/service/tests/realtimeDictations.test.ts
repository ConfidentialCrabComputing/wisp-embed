import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { createRealtimeDictations } from "../src/realtimeDictations.js";
import { ownerOf } from "../src/realtimeOwner.js";
import type { AssistantSwitches, AssistantVersion, OrganizationLink } from "../src/realtimeOwner.js";
import type { RealtimeDependencies, RealtimeDictations } from "../src/realtimeDictations.js";
import { createRealtimeMemory } from "../src/realtimeMemory.js";
import { createStartLimits } from "../src/realtimeStartLimits.js";
import { createFakeRealtime } from "./helpers/fakeRealtime.js";
import type { FakeRealtime } from "./helpers/fakeRealtime.js";

const endUserHash = randomBytes(32);
const scope = { organizationID: "o", assistantID: "a", endUserHash, endUserKey: randomBytes(32), browserKeyDigest: null, holderHash: endUserHash, usageGroupHash: null };
const model = { modelID: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime" };

let server: Server | undefined;
let registry: RealtimeDictations | undefined;

interface Setup {
  fake: FakeRealtime;
  registry: RealtimeDictations;
  trust: { trusted: boolean };
  holdOpening: { release: () => void; held: boolean; arrived?: boolean };
}

async function setup(openingMs?: number, overrides: Partial<RealtimeDependencies> = {}): Promise<Setup> {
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
    corrections: { correct: () => Promise.resolve() },
    memory: (onEvict) => createRealtimeMemory(1024 ** 3, onEvict),
    takeStart: () => undefined,
    takePublicStart: () => undefined,
    takePublicClip: () => undefined,
    openingMs,
    ...overrides,
  });
  return { fake, registry, trust, holdOpening };
}

const realtimeOn: AssistantSwitches = { dictation: true, realtimeDictation: true, allowedOrigins: [], limits: {} };
const firstVersion = "2026-01-01T00:00:00.000Z";
const secondVersion = "2026-01-01T00:00:00.001Z";
const appOrigin = "https://app.example";
const otherOrigin = "https://other.example";

function version(document: AssistantSwitches = realtimeOn, updatedAt = firstVersion): AssistantVersion {
  return { document, updatedAt };
}

function request(dictationID: string, current: AssistantVersion = version(), assistant: AssistantVersion = version()) {
  return { scope, dictationID, language: "fr", roomBytes: 4_096, assistant, currentAssistant: () => Promise.resolve<AssistantVersion | undefined>(current), organizationLink: () => Promise.resolve<OrganizationLink>({ kind: "linked", clerkOrganizationID: "org_test" }), secondsLeft: () => Promise.resolve({ left: 1, retryAt: "2026-01-02T00:00:00.000Z" }) };
}

async function accepted(dictations: RealtimeDictations, dictationID: string, assistant: AssistantVersion = version()) {
  const answer = await dictations.start(request(dictationID, assistant, assistant));
  if (answer.kind !== "accepted") {
    throw new Error("not accepted");
  }
  return answer.acceptanceID;
}

async function finished(dictations: RealtimeDictations, dictationID: string, assistant: AssistantVersion) {
  const acceptanceID = await accepted(dictations, dictationID, assistant);
  const call = { owner: ownerOf(scope, dictationID), acceptanceID, origin: undefined };
  const stream = dictations.live(call);
  if (typeof stream === "string") {
    throw new Error(stream);
  }
  stream.chunk(0, new Uint8Array(6400));
  stream.stop(0);
  await expect.poll(() => dictations.live(call)).toBe("dictationEnded");
  return acceptanceID;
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
    expect(await dictations.start(request(randomUUID(), version({ ...realtimeOn, realtimeDictation: false }, secondVersion)))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(await dictations.start({ ...request(randomUUID()), currentAssistant: () => Promise.resolve(undefined) })).toEqual({ kind: "refused", refusal: "dictationEnded" });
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
    const throwing = { ...request(dictationID), organizationLink: () => Promise.resolve<OrganizationLink>({ kind: "linked", clerkOrganizationID: "org\nbroken" }) };
    expect(await dictations.start(throwing)).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
    expect((await dictations.start(request(randomUUID()))).kind).toBe("accepted");
  });

  it("ends an opening whose Console link is refused before any socket, gives a start repeated meanwhile the same refusal, and frees the End User", async () => {
    const { registry: dictations, fake } = await setup();
    const dictationID = randomUUID();
    let answer: (link: OrganizationLink) => void = () => undefined;
    const pending = new Promise<OrganizationLink>((resolve) => (answer = resolve));
    const refusing = { ...request(dictationID), organizationLink: () => pending };
    const first = dictations.start(refusing);
    const repeated = dictations.start(request(dictationID));
    answer({ kind: "refused", refusal: "organizationNotLinked" });
    expect(await Promise.all([first, repeated])).toEqual([
      { kind: "refused", refusal: "organizationNotLinked" },
      { kind: "refused", refusal: "organizationNotLinked" },
    ]);
    expect(fake.calls).toEqual([]);
    expect(await dictations.start(request(dictationID))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect((await dictations.start(request(randomUUID()))).kind).toBe("accepted");
  });

  it("gives up an opening whose Console link lookup throws, and frees the End User", async () => {
    const { registry: dictations, fake } = await setup();
    const throwing = { ...request(randomUUID()), organizationLink: () => Promise.reject(new Error("database down")) };
    expect(await dictations.start(throwing)).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
    expect(fake.calls).toEqual([]);
    expect((await dictations.start(request(randomUUID()))).kind).toBe("accepted");
  });

  it("charges a start refused for want of memory once, whatever PUT and DELETE calls follow for its ID, and still charges an unseen DELETE", async () => {
    let taken = 0;
    const { registry: dictations } = await setup(undefined, {
      memory: (onEvict) => createRealtimeMemory(0, onEvict),
      takeStart: () => {
        taken += 1;
        return undefined;
      },
    });
    const refused = randomUUID();
    expect(await dictations.start(request(refused))).toEqual({ kind: "refused", refusal: "realtimeFull" });
    expect(await dictations.start(request(refused))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(dictations.end(ownerOf(scope, refused), true)).toBeUndefined();
    expect(dictations.end(ownerOf(scope, refused), true)).toBeUndefined();
    expect(taken).toBe(1);
    expect(dictations.end(ownerOf(scope, randomUUID()), true)).toBeUndefined();
    expect(taken).toBe(2);
  });

  it("charges a start whose opening failed once, whatever PUT and DELETE calls follow for its ID", async () => {
    let taken = 0;
    const { registry: dictations } = await setup(undefined, {
      takeStart: () => {
        taken += 1;
        return undefined;
      },
    });
    const failed = randomUUID();
    const throwing = { ...request(failed), organizationLink: () => Promise.resolve<OrganizationLink>({ kind: "linked", clerkOrganizationID: "org\nbroken" }) };
    expect(await dictations.start(throwing)).toEqual({ kind: "refused", refusal: "dictationUnavailable" });
    expect(await dictations.start(request(failed))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(dictations.end(ownerOf(scope, failed), true)).toBeUndefined();
    expect(taken).toBe(1);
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
    const acceptanceID = await accepted(dictations, dictationID, version({ ...realtimeOn, allowedOrigins: [appOrigin] }));
    expect(dictations.live({ owner: ownerOf(scope, dictationID), acceptanceID, origin: otherOrigin })).toBe("originNotAllowed");
    expect(typeof dictations.live({ owner: ownerOf(scope, dictationID), acceptanceID, origin: appOrigin })).toBe("object");
  });

  it("applies the re-read of a start to its own opening only, and never a version older than the one it knows", async () => {
    const { registry: dictations } = await setup();
    const before = version({ ...realtimeOn, allowedOrigins: [appOrigin] });
    const live = randomUUID();
    const liveAcceptance = await accepted(dictations, live, before);
    let answerRead: (value: AssistantVersion) => void = () => undefined;
    const opening = randomUUID();
    const otherEndUser = { ...scope, endUserHash: randomBytes(32) };
    const answer = dictations.start({ ...request(opening, before, before), scope: otherEndUser, currentAssistant: () => new Promise<AssistantVersion | undefined>((resolve) => (answerRead = resolve)) });
    dictations.assistantChanged("o", "a", version({ ...realtimeOn, allowedOrigins: [otherOrigin] }, secondVersion));
    answerRead(before);
    const openingAnswer = await answer;
    if (openingAnswer.kind !== "accepted") {
      throw new Error("not accepted");
    }
    for (const [owner, acceptanceID] of [
      [ownerOf(scope, live), liveAcceptance],
      [ownerOf(otherEndUser, opening), openingAnswer.acceptanceID],
    ] as const) {
      expect(dictations.live({ owner, acceptanceID, origin: appOrigin })).toBe("originNotAllowed");
      expect(typeof dictations.live({ owner, acceptanceID, origin: otherOrigin })).toBe("object");
    }
  });

  it("refuses a start once the Assistant's daily allowance is spent, with its reset, frees the place and gives the same refusal to a repeated start", async () => {
    const { registry: dictations, fake } = await setup();
    const dictationID = randomUUID();
    const limited = version({ ...realtimeOn, limits: { dictationSecondsPerDay: 60 } });
    const spent = { ...request(dictationID, limited, limited), secondsLeft: () => Promise.resolve({ left: 0, retryAt: new Date(Date.now() + 90_000).toISOString() }) };
    const answer = await dictations.start(spent);
    expect(answer).toMatchObject({ kind: "refused", refusal: "dictationBudgetExhausted", retryAt: expect.any(String) });
    expect(fake.calls).toHaveLength(0);
    expect(await dictations.start(spent)).toEqual(answer);
    expect(dictations.places.take(ownerOf(scope, dictationID).place)).toBe(true);
  });

  it("stops giving the allowance refusal to a repeated start once the Assistant changed", async () => {
    const { registry: dictations } = await setup();
    const limited = version({ ...realtimeOn, limits: { dictationSecondsPerDay: 60 } });
    const spent = { ...request(randomUUID(), limited, limited), secondsLeft: () => Promise.resolve({ left: 0, retryAt: new Date(Date.now() + 90_000).toISOString() }) };
    expect(await dictations.start(spent)).toMatchObject({ refusal: "dictationBudgetExhausted" });
    dictations.assistantChanged("o", "a", version({ ...realtimeOn, limits: { dictationSecondsPerDay: 3_600 } }, secondVersion));
    expect(await dictations.start(spent)).toEqual({ kind: "refused", refusal: "dictationEnded" });
  });

  it("answers a repeated start with dictationEnded once the reset of its allowance refusal has passed", async () => {
    const clock = { at: Date.now() };
    const { registry: dictations } = await setup(undefined, { now: () => clock.at });
    const limited = version({ ...realtimeOn, limits: { dictationSecondsPerDay: 60 } });
    const spent = { ...request(randomUUID(), limited, limited), secondsLeft: () => Promise.resolve({ left: 0, retryAt: new Date(clock.at + 60_000).toISOString() }) };
    expect(await dictations.start(spent)).toMatchObject({ refusal: "dictationBudgetExhausted" });
    clock.at += 59_000;
    expect(await dictations.start(spent)).toMatchObject({ refusal: "dictationBudgetExhausted" });
    clock.at += 1_000;
    expect(await dictations.start(spent)).toEqual({ kind: "refused", refusal: "dictationEnded" });
  });

  it.each<[string, AssistantSwitches, AssistantSwitches | undefined]>([
    ["it was accepted with", { ...realtimeOn, limits: { dictationSecondsPerDay: 1 } }, undefined],
    ["it was accepted with, though a Member raised it while live", { ...realtimeOn, limits: { dictationSecondsPerDay: 1 } }, { ...realtimeOn, limits: { dictationSecondsPerDay: 3_600 } }],
  ])("stops forwarding at the allowance %s, with a limit event, and still gives the final text", async (_label, first, changed) => {
    const { registry: dictations, fake } = await setup();
    const dictationID = randomUUID();
    const acceptanceID = await accepted(dictations, dictationID, version(first));
    if (changed) {
      dictations.assistantChanged("o", "a", version(changed, secondVersion));
    }
    const call = { owner: ownerOf(scope, dictationID), acceptanceID, origin: undefined };
    const stream = dictations.live(call);
    if (typeof stream === "string") {
      throw new Error(stream);
    }
    for (let index = 0; index < 8; index += 1) {
      stream.chunk(index, new Uint8Array(6400));
    }
    await expect.poll(() => dictations.live(call)).toBe("dictationEnded");
    expect(fake.calls[0]?.bytes).toBe(5 * 6400);
    const response = dictations.events(call, 0);
    if (typeof response === "string") {
      throw new Error(response);
    }
    expect(await response.text()).toContain('"type":"limit"');
  });

  it("keeps forwarding a dictation accepted without an allowance when a Member sets one while it is live", async () => {
    const { registry: dictations, fake } = await setup();
    const dictationID = randomUUID();
    const acceptanceID = await accepted(dictations, dictationID);
    dictations.assistantChanged("o", "a", version({ ...realtimeOn, limits: { dictationSecondsPerDay: 1 } }, secondVersion));
    const call = { owner: ownerOf(scope, dictationID), acceptanceID, origin: undefined };
    const stream = dictations.live(call);
    if (typeof stream === "string") {
      throw new Error(stream);
    }
    for (let index = 0; index < 8; index += 1) {
      stream.chunk(index, new Uint8Array(6400));
    }
    await expect.poll(() => fake.calls[0]?.bytes).toBe(8 * 6400);
    expect(typeof dictations.live(call)).toBe("object");
  });

  it("ends an open event stream from an origin the Assistant no longer allows", async () => {
    const { registry: dictations } = await setup();
    const dictationID = randomUUID();
    const acceptanceID = await accepted(dictations, dictationID, version({ ...realtimeOn, allowedOrigins: [appOrigin, otherOrigin] }));
    const response = dictations.events({ owner: ownerOf(scope, dictationID), acceptanceID, origin: appOrigin }, 0);
    if (typeof response === "string") {
      throw new Error(response);
    }
    const reading = response.text();
    dictations.assistantChanged("o", "a", version({ ...realtimeOn, allowedOrigins: [otherOrigin] }, secondVersion));
    expect(await reading).toBe("");
  });

  it("ends a live dictation of an Assistant without a backend when its public access is suspended, and only then", async () => {
    const { registry: dictations } = await setup();
    const dictationID = randomUUID();
    const open = { ...realtimeOn, access: "noBackend", publicAccess: true };
    const acceptanceID = await accepted(dictations, dictationID, version(open));
    const call = { owner: ownerOf(scope, dictationID), acceptanceID, origin: undefined };
    dictations.assistantChanged("o", "a", version({ ...open, allowedOrigins: [appOrigin] }, secondVersion));
    expect(typeof dictations.live(call)).toBe("object");
    dictations.assistantChanged("o", "a", version({ ...open, publicAccess: false }, new Date(Date.parse(secondVersion) + 1_000).toISOString()));
    expect(dictations.live(call)).toBe("dictationEnded");
  });

  it("drops the kept result of a dictation live when its Assistant is deleted", async () => {
    const { registry: dictations } = await setup();
    const dictationID = randomUUID();
    const acceptanceID = await accepted(dictations, dictationID);
    dictations.assistantChanged("o", "a", undefined);
    expect(dictations.events({ owner: ownerOf(scope, dictationID), acceptanceID, origin: undefined }, 0)).toBe("dictationExpired");
  });

  it("takes the new allowed origins for a kept result even when the same change turns realtime off", async () => {
    const { registry: dictations } = await setup();
    const dictationID = randomUUID();
    const acceptanceID = await finished(dictations, dictationID, version({ ...realtimeOn, allowedOrigins: [appOrigin] }));
    dictations.assistantChanged("o", "a", version({ dictation: true, realtimeDictation: false, allowedOrigins: [otherOrigin], limits: {} }, secondVersion));
    expect(dictations.events({ owner: ownerOf(scope, dictationID), acceptanceID, origin: appOrigin }, 0)).toBe("originNotAllowed");
  });
});

describe("the starts of an Assistant without a backend", () => {
  const publicOn: AssistantSwitches = { ...realtimeOn, access: "noBackend", publicAccess: true, limits: { dictationSecondsPerDay: 600 } };

  function counted(publicWait?: number, sharedWait?: number) {
    const taken = { public: 0, shared: 0, reads: 0 };
    const waits = { public: publicWait, shared: sharedWait };
    const overrides = {
      takePublicStart: () => {
        taken.public += 1;
        return waits.public;
      },
      takeStart: () => {
        taken.shared += 1;
        return waits.shared;
      },
    };
    return { taken, waits, overrides };
  }

  function publicRequest(dictationID: string, taken: { reads: number }, left = 1) {
    const assistant = version(publicOn);
    return {
      ...request(dictationID, assistant, assistant),
      currentAssistant: () => {
        taken.reads += 1;
        return Promise.resolve<AssistantVersion | undefined>(assistant);
      },
      secondsLeft: () => Promise.resolve({ left, retryAt: new Date(Date.now() + 90_000).toISOString() }),
    };
  }

  it("refuses with tooManyStarts from the Assistant's bucket before any database read or shared bucket", async () => {
    const { taken, overrides } = counted(5);
    const { registry: dictations } = await setup(undefined, overrides);
    expect(await dictations.start(publicRequest(randomUUID(), taken))).toEqual({ kind: "refused", refusal: "tooManyStarts", retryAfterSeconds: 5 });
    expect(taken).toEqual({ public: 1, shared: 0, reads: 0 });
  });

  it("refuses a spent allowance with its reset and takes nothing from the shared buckets", async () => {
    const { taken, overrides } = counted();
    const { registry: dictations } = await setup(undefined, overrides);
    expect(await dictations.start(publicRequest(randomUUID(), taken, 0))).toMatchObject({ kind: "refused", refusal: "dictationBudgetExhausted", retryAt: expect.any(String) });
    expect([taken.public, taken.shared]).toEqual([1, 0]);
  });

  it("takes from the shared buckets once the allowance has room, refuses with their wait, and frees the place", async () => {
    const { taken, waits, overrides } = counted(undefined, 7);
    const { registry: dictations } = await setup(undefined, overrides);
    expect(await dictations.start(publicRequest(randomUUID(), taken))).toEqual({ kind: "refused", refusal: "tooManyStarts", retryAfterSeconds: 7 });
    expect([taken.public, taken.shared]).toEqual([1, 1]);
    waits.shared = undefined;
    expect((await dictations.start(publicRequest(randomUUID(), taken))).kind).toBe("accepted");
    expect([taken.public, taken.shared]).toEqual([2, 2]);
  });

  it("charges an unseen DELETE to the Assistant's bucket first, and to the shared buckets only when it has room", async () => {
    const { taken, waits, overrides } = counted(5);
    const { registry: dictations } = await setup(undefined, overrides);
    expect(dictations.end(ownerOf(scope, randomUUID()), true, scope.assistantID)).toEqual({ refusal: "tooManyStarts", retryAfterSeconds: 5 });
    expect([taken.public, taken.shared]).toEqual([1, 0]);
    waits.public = undefined;
    expect(dictations.end(ownerOf(scope, randomUUID()), true, scope.assistantID)).toBeUndefined();
    expect([taken.public, taken.shared]).toEqual([2, 1]);
  });

  it("keeps a busy public Assistant from emptying the Organization's bucket, so another Assistant of the Organization still starts", async () => {
    const limits = createStartLimits({ endUser: { burst: 6, perSecond: 0.1 }, publicAssistant: { burst: 2, perSecond: 0.001 }, publicClip: { burst: 30, perSecond: 1 }, organization: { burst: 3, perSecond: 0.001 }, provider: { burst: 100, perSecond: 10 } });
    const { registry: dictations } = await setup(undefined, { takeStart: limits.take, takePublicStart: limits.takePublic });
    const reads = { reads: 0 };
    const visitor = (dictationID: string) => ({ ...publicRequest(dictationID, reads), scope: { ...scope, endUserHash: randomBytes(32) } });
    expect((await dictations.start(visitor(randomUUID()))).kind).toBe("accepted");
    expect((await dictations.start(visitor(randomUUID()))).kind).toBe("accepted");
    expect(await dictations.start(visitor(randomUUID()))).toMatchObject({ kind: "refused", refusal: "tooManyStarts" });
    const sibling = { ...request(randomUUID()), scope: { ...scope, assistantID: "b", endUserHash: randomBytes(32) } };
    expect((await dictations.start(sibling)).kind).toBe("accepted");
  });

  it("answers a repeated PUT with dictationEnded and charges a later DELETE nothing after the shared buckets refused a public start", async () => {
    const { taken, overrides } = counted(undefined, 7);
    const { registry: dictations } = await setup(undefined, overrides);
    const dictationID = randomUUID();
    expect(await dictations.start(publicRequest(dictationID, taken))).toEqual({ kind: "refused", refusal: "tooManyStarts", retryAfterSeconds: 7 });
    expect(await dictations.start(publicRequest(dictationID, taken))).toEqual({ kind: "refused", refusal: "dictationEnded" });
    expect(dictations.end(ownerOf(scope, dictationID), true, scope.assistantID)).toBeUndefined();
    expect([taken.public, taken.shared]).toEqual([1, 1]);
  });

  it("leaves an Assistant with a backend on the shared buckets alone", async () => {
    const { taken, overrides } = counted(5);
    const { registry: dictations } = await setup(undefined, overrides);
    expect((await dictations.start(request(randomUUID()))).kind).toBe("accepted");
    expect(dictations.end(ownerOf(scope, randomUUID()), true)).toBeUndefined();
    expect([taken.public, taken.shared]).toEqual([0, 2]);
  });
});
