import { afterEach, describe, expect, it, vi } from "vitest";
import { createManagementClient } from "../src/managementClient.js";
import type { ManagementClient } from "../src/managementClient.js";
import { sealedFetch } from "./helpers/sealedFetch.js";

const clients: ManagementClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) {
    client.close();
  }
});

describe("the management client", () => {
  it("seals a freshly requested credential in each inner request without restarting a young channel", async () => {
    const credentials = ["clerk-first", "clerk-refreshed"];
    const getCredential = vi.fn(async () => credentials.shift() ?? "");
    const inner = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const client = createManagementClient({ serviceURL: "http://127.0.0.1:8787", verification: "off", fetch: sealedFetch(inner), getCredential });
    clients.push(client);

    await expect(client.request({ method: "GET", path: "/v1/assistants" })).resolves.toBeInstanceOf(Response);
    await expect(client.request({ method: "GET", path: "/v1/models" })).resolves.toBeInstanceOf(Response);

    expect(getCredential).toHaveBeenCalledTimes(2);
    expect(inner.mock.calls.map(([, init]) => init?.headers)).toEqual([{ authorization: "Bearer clerk-first" }, { authorization: "Bearer clerk-refreshed" }]);
  });

  it("JSON encodes bodies inside the encrypted request", async () => {
    const inner = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const client = createManagementClient({ serviceURL: "http://127.0.0.1:8787", verification: "off", fetch: sealedFetch(inner), getCredential: async () => "clerk-token" });
    clients.push(client);

    await client.request({ method: "PUT", path: "/v1/assistants/a", body: { name: "Support" } });

    expect(inner.mock.calls[0]?.[1]).toMatchObject({
      method: "PUT",
      headers: { authorization: "Bearer clerk-token", "content-type": "application/json" },
      body: JSON.stringify({ name: "Support" }),
    });
  });

  it("keeps one handshake across credential refreshes and reports the channel status", async () => {
    const outerPaths: string[] = [];
    const sealed = sealedFetch(vi.fn<typeof fetch>(async () => new Response(null, { status: 204 })));
    const recording: typeof fetch = (input, init) => {
      outerPaths.push(new URL(String(input)).pathname);
      return sealed(input, init);
    };
    let refreshes = 0;
    const client = createManagementClient({
      serviceURL: "http://127.0.0.1:8787",
      verification: "off",
      fetch: recording,
      getCredential: async () => {
        refreshes += 1;
        return `clerk-${refreshes}`;
      },
    });
    clients.push(client);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await client.request({ method: "GET", path: "/v1/assistants" });
    }
    expect(refreshes).toBe(3);
    expect(outerPaths.filter((path) => path === "/v1/handshake")).toHaveLength(1);
    expect(client.status).toBe("active");
  });

  it("sends nothing when the credential cannot be obtained", async () => {
    const inner = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const client = createManagementClient({ serviceURL: "http://127.0.0.1:8787", verification: "off", fetch: sealedFetch(inner), getCredential: async () => Promise.reject(new Error("signed out")) });
    clients.push(client);
    await expect(client.request({ method: "GET", path: "/v1/assistants" })).rejects.toThrow("signed out");
    expect(inner).not.toHaveBeenCalled();
  });

  it("passes cancellation to the channel", async () => {
    const inner = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const client = createManagementClient({ serviceURL: "http://127.0.0.1:8787", verification: "off", fetch: sealedFetch(inner), getCredential: async () => "clerk-token" });
    clients.push(client);
    const controller = new AbortController();
    controller.abort();
    await expect(client.request({ method: "GET", path: "/v1/assistants", signal: controller.signal })).rejects.toThrow();
    expect(inner).not.toHaveBeenCalled();
  });
});
