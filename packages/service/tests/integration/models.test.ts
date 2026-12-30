import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { publicModel } from "../../src/catalogue.js";
import type { RunningService } from "../../src/service.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, publicDocument, testDocument, newClerkOrganizationID } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { fixtureCatalogue, fixtureCataloguePolicy, fixtureProxyModels } from "../helpers/catalogueFixture.js";
import type { ProxyModels } from "../helpers/catalogueFixture.js";
import { serviceCredential, startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import type { Scenario } from "../helpers/fakeStreams.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { createConversationFor, modelRequests, serviceConfig, startTestService } from "../helpers/stack.js";

const database = isolatedDatabase("wisp_embed_models");
const fixture = { models: fixtureProxyModels(), defaultModelID: "fake-model" };

let fake: FakeProxy;
let services: RunningService[] = [];

beforeAll(async () => {
  await database.create();
});

afterAll(async () => {
  await database.drop();
});

beforeEach(async () => {
  fake = await startFakeProxy();
});

afterEach(async () => {
  for (const service of services) {
    await service.close();
  }
  services = [];
  await fake.close();
});

interface ListedModels {
  models: ProxyModels;
  defaultModelID: string;
}

function catalogueOf(modelIDs: string[], defaultModelID: string): ListedModels {
  const [first = {}] = fixture.models.data;
  return { models: { ...fixture.models, data: modelIDs.map((modelID) => ({ ...first, id: modelID, label: modelID })) }, defaultModelID };
}

async function startOn(listed: ListedModels): Promise<RunningService> {
  fake.set({ models: listed.models });
  const service = await startTestService(serviceConfig(fake, { databaseURL: database.url, cataloguePolicy: { ...fixtureCataloguePolicy, defaultModelID: listed.defaultModelID } }), () => undefined);
  services.push(service);
  return service;
}

async function stop(service: RunningService): Promise<void> {
  services = services.filter((entry) => entry !== service);
  await service.close();
}

function pinnedModels(): string[] {
  return modelRequests(fake).map((request) => String((JSON.parse(request.body) as { model: string }).model));
}

function read(service: RunningService, key: string, assistantID: string): Promise<TestAssistant> {
  return call<TestAssistant>(service.url, "GET", `/v1/assistants/${assistantID}`, { key }).then((response) => response.body);
}

describe("the model catalogue at startup", () => {
  it("reads wisp-proxy's model list with the service credential", async () => {
    await startOn(fixture);
    expect(fake.modelListReads.map((request) => [request.authValid, request.headers["x-wisp-proxy-auth"]])).toEqual([[true, `Bearer ${serviceCredential}`]]);
  });

  it("keeps Assistants manageable with an empty catalogue, and fails their Turns modelUnavailable without a model call", async () => {
    const service = await startOn({ models: { object: "list", data: [] }, defaultModelID: "fake-model" });
    const { key } = (await createTestOrganization(service.url, "Example", newClerkOrganizationID())).apiKey;
    expect((await call(service.url, "GET", "/v1/models", { key })).body).toEqual({ models: [] });
    const { model: _model, ...withoutModel } = testDocument();
    expect((await createTestAssistant(service.url, key, withoutModel)).document.model).toBe("fake-model");
    const { assistantID } = await createTestAssistant(service.url, key, testDocument({ model: "not-listed-yet" }));
    const opened = await createConversationFor(service.url, key, assistantID);
    expect(await opened.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    opened.client.close();
    expect(pinnedModels()).toEqual([]);
    expect((await read(service, key, assistantID)).document.model).toBe("not-listed-yet");
  });

  it("leaves an Assistant on its model when the default changes", async () => {
    const before = await startOn(fixture);
    const { key } = (await createTestOrganization(before.url, "Example", newClerkOrganizationID())).apiKey;
    const { model: _model, ...withoutModel } = testDocument();
    const { assistantID } = await createTestAssistant(before.url, key, withoutModel);
    await stop(before);
    const after = await startOn(catalogueOf(["fake-model", "fake-other"], "fake-other"));
    const kept = await read(after, key, assistantID);
    expect([kept.document.model, kept.modelWithdrawal]).toEqual(["fake-model", null]);
  });
});

describe("the models API", () => {
  it("lists the catalogue to any API key, without the proxy's own fields", async () => {
    const service = await startOn(fixture);
    const organization = await createTestOrganization(service.url, "Example", newClerkOrganizationID());
    const assistant = await createTestAssistant(service.url, organization.apiKey.key);
    const scoped = await createTestKey(service.url, organization.apiKey.key, { name: "scoped", assistantIDs: [assistant.assistantID] });
    const expected = { models: fixtureCatalogue().models.map(publicModel) };
    for (const key of [organization.apiKey.key, scoped.key]) {
      const response = await call(service.url, "GET", "/v1/models", { key });
      expect([response.status, response.body]).toEqual([200, expected]);
      expect(JSON.stringify(response.body)).not.toContain("inputCostPerMillion");
    }
    expect((await call(service.url, "GET", "/v1/models")).status).toBe(401);
  });
});

describe("an Assistant's model", () => {
  it("is the default when a new Assistant names none, must be listed, and must be named on replace", async () => {
    const service = await startOn(fixture);
    const { key } = (await createTestOrganization(service.url, "Example", newClerkOrganizationID())).apiKey;
    const { model: _model, ...withoutModel } = testDocument();
    const created = await createTestAssistant(service.url, key, withoutModel);
    expect(created.document.model).toBe("fake-model");
    expect((await createTestAssistant(service.url, key, testDocument({ model: "fake-other" }))).document.model).toBe("fake-other");
    const refusals = [
      await call(service.url, "POST", "/v1/assistants", { key, body: testDocument({ model: "unlisted" }) }),
      await call(service.url, "PUT", `/v1/assistants/${created.assistantID}`, { key, body: testDocument({ model: "unlisted" }) }),
      await call(service.url, "PUT", `/v1/assistants/${created.assistantID}`, { key, body: withoutModel }),
    ];
    expect(refusals.map((response) => [response.status, response.body])).toEqual([
      [400, { error: "invalidRequest", issues: [{ path: "model", message: "The model is not in the catalogue" }] }],
      [400, { error: "invalidRequest", issues: [{ path: "model", message: "The model is not in the catalogue" }] }],
      [400, { error: "invalidRequest", issues: [{ path: "model", message: "The model is required when replacing an Assistant" }] }],
    ]);
  });

  it("moves to the default when its model is withdrawn, serves the default on the next Turn, and reports the move until a save", async () => {
    const before = await startOn(fixture);
    const { key } = (await createTestOrganization(before.url, "Example", newClerkOrganizationID())).apiKey;
    const { assistantID } = await createTestAssistant(before.url, key, testDocument({ model: "fake-other" }));
    await stop(before);
    const withoutOther = catalogueOf(["fake-model"], "fake-model");
    const after = await startOn(withoutOther);
    const moved = await read(after, key, assistantID);
    expect(moved.document.model).toBe("fake-model");
    expect(moved.modelWithdrawal).toEqual({ previousModelID: "fake-other", movedAt: expect.any(String) });
    const reopened = await createConversationFor(after.url, key, assistantID);
    expect(await reopened.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    reopened.client.close();
    expect(pinnedModels()).toEqual(["fake-a:fixed:fake-model"]);
    const saved = await call<TestAssistant>(after.url, "PUT", `/v1/assistants/${assistantID}`, { key, body: moved.document });
    expect([saved.status, saved.body.modelWithdrawal, saved.body.document.model]).toEqual([200, null, "fake-model"]);
    await stop(after);
    const again = await startOn(withoutOther);
    expect((await read(again, key, assistantID)).modelWithdrawal).toBeNull();
  });

  it("keeps the withdrawal notice when only public access changes", async () => {
    const before = await startOn(fixture);
    const { key } = (await createTestOrganization(before.url)).apiKey;
    const { assistantID } = await createTestAssistant(before.url, key, publicDocument({ model: "fake-other" }));
    await stop(before);
    const after = await startOn(catalogueOf(["fake-model"], "fake-model"));
    expect((await read(after, key, assistantID)).modelWithdrawal?.previousModelID).toBe("fake-other");
    const suspended = await call<TestAssistant>(after.url, "PUT", `/v1/assistants/${assistantID}/public-access`, { key, body: { publicAccess: false } });
    expect([suspended.status, suspended.body.document.publicAccess, suspended.body.modelWithdrawal?.previousModelID]).toEqual([200, false, "fake-other"]);
    await stop(after);
  });

  it("gives a moved Assistant a new version, so a save built on the version before the move is refused", async () => {
    const before = await startOn(fixture);
    const { key } = (await createTestOrganization(before.url)).apiKey;
    const created = await createTestAssistant(before.url, key, testDocument({ model: "fake-other" }));
    await stop(before);
    const after = await startOn(catalogueOf(["fake-model"], "fake-model"));
    const moved = await read(after, key, created.assistantID);
    expect(moved.updatedAt > created.updatedAt).toBe(true);
    const path = `/v1/assistants/${created.assistantID}?${new URLSearchParams({ ifUpdatedAt: created.updatedAt }).toString()}`;
    const stale = await call(after.url, "PUT", path, { key, body: testDocument({ model: "fake-model" }) });
    expect([stale.status, stale.body]).toEqual([409, { error: "assistantChanged" }]);
    expect((await read(after, key, created.assistantID)).modelWithdrawal?.previousModelID).toBe("fake-other");
    await stop(after);
  });

  it("keeps the first notice when the model it was moved to is withdrawn as well", async () => {
    const first = await startOn(catalogueOf(["base", "one", "two"], "base"));
    const { key } = (await createTestOrganization(first.url, "Example", newClerkOrganizationID())).apiKey;
    const { assistantID } = await createTestAssistant(first.url, key, testDocument({ model: "one" }));
    await stop(first);
    const second = await startOn(catalogueOf(["base", "two"], "two"));
    const once = await read(second, key, assistantID);
    expect([once.document.model, once.modelWithdrawal?.previousModelID]).toEqual(["two", "one"]);
    await stop(second);
    const third = await startOn(catalogueOf(["base"], "base"));
    const twice = await read(third, key, assistantID);
    expect([twice.document.model, twice.modelWithdrawal]).toEqual(["base", once.modelWithdrawal]);
  });

  it("is reconciled before a Turn when another instance stored a model this catalogue does not list", async () => {
    const service = await startOn(fixture);
    const other = await startOn(catalogueOf(["fake-model", "retired"], "fake-model"));
    const { key } = (await createTestOrganization(service.url, "Example", newClerkOrganizationID())).apiKey;
    const { assistantID } = await createTestAssistant(other.url, key, testDocument({ model: "retired" }));
    const opened = await createConversationFor(service.url, key, assistantID);
    expect(await opened.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    opened.client.close();
    expect(pinnedModels()).toEqual(["fake-a:fixed:fake-model"]);
    expect((await read(service, key, assistantID)).modelWithdrawal?.previousModelID).toBe("retired");
  });

  it("refuses a message of an Organization without a verified link before it reconciles the Assistant's model", async () => {
    const service = await startOn(fixture);
    const other = await startOn(catalogueOf(["fake-model", "retired"], "fake-model"));
    const { key } = (await createTestOrganization(service.url, "Example")).apiKey;
    const { assistantID } = await createTestAssistant(other.url, key, testDocument({ model: "retired" }));
    const opened = await createConversationFor(service.url, key, assistantID);
    expect(await opened.conversation.sendMessage("Hi")).toMatchObject({ status: "failed", httpStatus: 403, code: "organizationNotLinked" });
    opened.client.close();
    const stored = await read(service, key, assistantID);
    expect([stored.modelWithdrawal ?? null, stored.document.model]).toEqual([null, "retired"]);
  });
});

describe("pinned providers", () => {
  async function conversation(): Promise<Conversation> {
    const service = await startOn(fixture);
    const { key } = (await createTestOrganization(service.url, "Example", newClerkOrganizationID())).apiKey;
    const { assistantID } = await createTestAssistant(service.url, key);
    return (await createConversationFor(service.url, key, assistantID)).conversation;
  }

  it("moves on to the next evaluated provider when one fails before its stream starts", async () => {
    fake.set({ failingProviders: ["fake-a"] });
    const ends: unknown[] = [];
    const onEvent = (event: { kind: string }) => {
      if (event.kind === "turn.completed") {
        ends.push(event);
      }
    };
    expect(await (await conversation()).sendMessage("Hi", { onEvent })).toMatchObject({ status: "completed" });
    expect(pinnedModels()).toEqual(["fake-a:fixed:fake-model", "fake-b:fixed:fake-model"]);
    expect(ends).toMatchObject([{ timings: { providerID: "fake-b" } }]);
  });

  it("moves on to the next evaluated provider when the connection for one fails", async () => {
    fake.set({ unreachableProviders: ["fake-a"] });
    expect(await (await conversation()).sendMessage("Hi")).toMatchObject({ status: "completed" });
    expect(pinnedModels()).toEqual(["fake-a:fixed:fake-model", "fake-b:fixed:fake-model"]);
  });

  it("fails when every evaluated provider fails, and never moves on after a client error", async () => {
    const opened = await conversation();
    fake.set({ failingProviders: ["fake-a", "fake-b"] });
    expect(await opened.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(pinnedModels()).toHaveLength(2);
    fake.set({ failingProviders: [], scenario: "badRequest" });
    expect(await opened.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(pinnedModels()).toHaveLength(3);
  });

  it("never moves on once a stream has started, after a metadata mismatch or after a redirect", async () => {
    const opened = await conversation();
    const expected: [Scenario, object][] = [
      ["dropMidStream", { status: "failed", reason: "modelFailed", endedBy: "service" }],
      ["noFinish", { status: "failed", reason: "modelFailed", endedBy: "service" }],
      ["otherModel", { status: "failed", reason: "modelMismatch", endedBy: "service" }],
      ["redirect", { status: "failed", reason: "modelUnavailable", endedBy: "service" }],
    ];
    for (const [index, [scenario, outcome]] of expected.entries()) {
      fake.set({ scenario });
      expect(await opened.sendMessage("Hi"), scenario).toMatchObject(outcome);
      expect(pinnedModels(), scenario).toHaveLength(index + 1);
    }
  });

  it("fails a stream that the proxy says another provider served", async () => {
    fake.set({ scenario: "otherProvider" });
    expect(await (await conversation()).sendMessage("Hi")).toEqual({ status: "failed", reason: "modelMismatch", endedBy: "service" });
  });
});
