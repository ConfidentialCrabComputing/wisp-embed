import { describe, expect, it } from "vitest";
import { createManagementAPI } from "../src/managementAPI.js";
import { assistant, document, fakeClient, json, models } from "./fixtures.js";

describe("the management API", () => {
  it("sends each operation as one request and reads its body", async () => {
    const client = fakeClient((request) => {
      if (request.path === "/v1/models") {
        return json(200, { models });
      }
      if (request.method === "GET" && request.path === "/v1/assistants") {
        return json(200, { assistants: [assistant()] });
      }
      if (request.method === "POST") {
        return json(201, assistant());
      }
      return json(200, assistant());
    });
    const api = createManagementAPI(client);
    expect(await api.listModels()).toEqual({ kind: "ok", value: models });
    expect(await api.listAssistants()).toEqual({
      kind: "ok",
      value: [assistant()],
    });
    expect(await api.readAssistant("a/1")).toEqual({
      kind: "ok",
      value: assistant(),
    });
    expect(await api.createAssistant(document)).toEqual({
      kind: "ok",
      value: assistant(),
    });
    expect(await api.replaceAssistant("a1", document)).toEqual({
      kind: "ok",
      value: assistant(),
    });
    expect(
      client.requests.map(({ method, path, body }) => ({ method, path, body })),
    ).toEqual([
      { method: "GET", path: "/v1/models", body: undefined },
      { method: "GET", path: "/v1/assistants", body: undefined },
      { method: "GET", path: "/v1/assistants/a%2F1", body: undefined },
      { method: "POST", path: "/v1/assistants", body: document },
      { method: "PUT", path: "/v1/assistants/a1", body: document },
    ]);
  });

  it("treats a rejected request, a lost answer, a broken stream and an unreadable success as unknown", async () => {
    for (const failure of [
      "requestRejected",
      "responseLost",
      "streamBroken",
    ] as const) {
      expect(
        await createManagementAPI(
          fakeClient(() => ({ failure })),
        ).createAssistant(document),
      ).toEqual({ kind: "unknown" });
    }
    expect(
      await createManagementAPI(
        fakeClient(() => new Response("{", { status: 201 })),
      ).createAssistant(document),
    ).toEqual({ kind: "unknown" });
  });

  it("reports definite failures as refusals", async () => {
    expect(
      await createManagementAPI(
        fakeClient(() => ({ failure: "attestationFailed" })),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 0, error: "attestationFailed" });
    expect(
      await createManagementAPI(
        fakeClient(() => json(401, { error: "unauthenticated" })),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 401, error: "unauthenticated" });
    expect(
      await createManagementAPI(
        fakeClient(() => json(500, {})),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 500, error: "failed" });
    expect(
      await createManagementAPI(
        fakeClient(() => new Response("oops", { status: 502 })),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 502, error: "unreadableResponse" });
    const throwing = fakeClient(() => Promise.reject(new Error("no token")));
    expect(await createManagementAPI(throwing).listAssistants()).toEqual({
      kind: "refused",
      status: 0,
      error: "credentialUnavailable",
    });
  });

  it("returns validation issues", async () => {
    const issues = [{ path: "clientTools.0.parameters", message: "bad" }];
    expect(
      await createManagementAPI(
        fakeClient(() => json(400, { error: "invalidRequest", issues })),
      ).createAssistant(document),
    ).toEqual({ kind: "invalid", issues });
    expect(
      await createManagementAPI(
        fakeClient(() => json(400, { error: "payloadTooLarge" })),
      ).createAssistant(document),
    ).toEqual({ kind: "refused", status: 400, error: "payloadTooLarge" });
  });

  it("treats a request aborted by closing the channel as unknown", async () => {
    const aborted = fakeClient(() => Promise.reject(new DOMException("The channel was closed.", "AbortError")));
    expect(await createManagementAPI(aborted).listAssistants()).toEqual({ kind: "unknown" });
  });
});
