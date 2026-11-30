import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../../src/client.js";
import { closeClients, embedClient, listed } from "../helpers/embedHarness.js";
import { sealedFetch } from "../helpers/sealedFetch.js";

const library = vi.hoisted(() => ({ loaded: 0 }));

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@confidentialcrabcomputing/attestation-schema", async (importOriginal) => {
  library.loaded += 1;
  const actual = await importOriginal<typeof import("@confidentialcrabcomputing/attestation-schema")>();
  return { ...actual, loadDcapVerifyQuote: () => async () => ({ status: "UpToDate" }) };
});

declare global {
  interface ImportMeta {
    glob: <T>(pattern: string, options: { query: string; import: string; eager: true }) => Record<string, T>;
  }
}

const sources = import.meta.glob<string>("../../src/*.ts", { query: "?raw", import: "default", eager: true });
const specifier = /(?:import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

afterEach(() => {
  closeClients();
});

describe("the verifier library", () => {
  it("is not loaded with verification off, nor before an answer passed check 1, and is loaded once a handshake reaches check 2", async () => {
    const off = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }), fetch: sealedFetch(async () => Response.json({ conversations: [] })), verification: "off" });
    expect(await off.listConversations()).toEqual({ conversations: [] });
    off.close();
    const gateway = await embedClient();
    gateway.enclave.handshakes.push(() => new Response("<html>Forbidden</html>", { status: 403 }));
    expect(await gateway.client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "channelFailed" });
    expect(library.loaded).toBe(0);
    expect(await listed(gateway.enclave, gateway.client)).toEqual({ conversations: [] });
    expect(library.loaded).toBe(1);
  });

  it("is reached from the SDK's sources only through a dynamic import or a type, and no source reaches another package, Node built-ins included", () => {
    const found: { file: string; specifier: string; typeOnly: boolean; dynamic: boolean }[] = [];
    for (const [path, text] of Object.entries(sources)) {
      const file = path.slice("../../src/".length);
      for (const match of text.matchAll(specifier)) {
        found.push({ file, specifier: match[2] ?? match[3] ?? "", typeOnly: match[1] !== undefined, dynamic: match[3] !== undefined });
      }
    }
    expect(Object.keys(sources)).toContain("../../src/client.ts");
    expect(found.filter((entry) => entry.specifier.startsWith(".") && !entry.specifier.startsWith("./"))).toEqual([]);
    expect([...'import "node:fs";\nimport { a } from "./b.js";'.matchAll(specifier)].map((match) => match[2])).toEqual(["node:fs", "./b.js"]);
    const external = found.filter((entry) => !entry.specifier.startsWith(".") && !entry.specifier.startsWith("@usewisp/embed-"));
    expect([...new Set(external.map((entry) => entry.specifier))].sort()).toEqual(["@confidentialcrabcomputing/attestation-schema"]);
    const schema = found.filter((entry) => entry.specifier === "@confidentialcrabcomputing/attestation-schema");
    expect(schema.filter((entry) => !entry.typeOnly && !entry.dynamic)).toEqual([]);
    expect([...new Set(schema.map((entry) => entry.file))]).toEqual(["verifyHandshake.ts"]);
  });
});
