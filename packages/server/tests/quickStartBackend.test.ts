import { afterEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  listed: [] as { keyID: string; name: string; createdByMember?: string | null }[],
  deleted: [] as string[],
}));

vi.mock("@usewisp/embed-server/serverClient", () => ({
  createServerClient: () => ({
    request: async (request: { method: string; path: string }) => {
      if (request.method === "DELETE") {
        server.deleted.push(request.path);
        return new Response(null, { status: 204 });
      }
      return Response.json({ apiKeys: server.listed });
    },
    close: () => undefined,
  }),
}));

const { checkOnlyKey } = await import("../examples/quickStartBackend.js");

const received = { keyID: "kReceived", key: "wek_received", requestID: "lostRequestID0123456789" };
const own = { keyID: "kReceived", name: "acme-backend 0123456789abcdef", createdByMember: null };

afterEach(() => {
  server.listed = [];
  server.deleted = [];
});

describe("checkOnlyKey", () => {
  it("passes with only the received key", async () => {
    server.listed = [own];
    await expect(checkOnlyKey(received)).resolves.toEqual([]);
  });

  it("refuses an unknown key that no Member created", async () => {
    server.listed = [own, { keyID: "kPlanted", name: "planted", createdByMember: null }];
    await expect(checkOnlyKey(received)).rejects.toThrow("never received");
  });

  it("refuses an unknown key from a service that does not list createdByMember yet", async () => {
    server.listed = [own, { keyID: "kPlanted", name: "planted" }];
    await expect(checkOnlyKey(received)).rejects.toThrow("never received");
  });

  it("returns the keys Members requested in the Console, for the team to confirm", async () => {
    const consoleKey = { keyID: "kConsole", name: "web", createdByMember: "user_Ada" };
    server.listed = [own, consoleKey];
    await expect(checkOnlyKey(received)).resolves.toEqual([consoleKey]);
  });

  it("revokes a lost enrollment key before it classifies the others", async () => {
    server.listed = [own, { keyID: "kLost", name: "acme-backend lostRequestID012", createdByMember: null }];
    await expect(checkOnlyKey(received, ["lostRequestID0123456789"])).resolves.toEqual([]);
    expect(server.deleted).toEqual(["/v1/api-keys/kLost"]);
  });
});
