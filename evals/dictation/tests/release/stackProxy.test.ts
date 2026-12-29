import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../../src/release/stack/stackCli.js";
import type { StackContext } from "../../src/release/stack/stackCli.js";
import type { StackProxy } from "../../src/release/stack/stackRun.js";

const packageRoot = path.join(import.meta.dirname, "..", "..");

function context(env: NodeJS.ProcessEnv, opened: StackProxy[]): StackContext & { printed: string[] } {
  const printed: string[] = [];
  return {
    env,
    print: (text) => printed.push(text),
    packageRoot,
    resultsRoot: mkdtempSync(path.join(tmpdir(), "stack-cli-")),
    runtime: { node: "v24.24.0", openssl: "3.5.10" },
    dirty: () => false,
    decode: async () => Buffer.alloc(32_000),
    open: async (proxy) => {
      opened.push(proxy);
      throw new Error("stack not started in this test");
    },
    sleep: async () => undefined,
    printed,
  };
}

describe("the full-stack CLI", () => {
  it("refuses a deployed wisp-proxy without the Clerk organization it bills for the run, and an ID of another shape", async () => {
    const opened: StackProxy[] = [];
    const missing = context({ PROXY_URL: "https://proxy.test", PROXY_SERVICE_CREDENTIAL: "credential", CLERK_ORGANIZATION_ID: "" }, opened);
    expect(await main(["smoke"], missing)).toBe(2);
    expect(missing.printed[0]).toContain("Set CLERK_ORGANIZATION_ID to the Clerk organization");
    const malformed = context({ PROXY_URL: "http://127.0.0.1:4100", PROXY_SERVICE_CREDENTIAL: "credential", CLERK_ORGANIZATION_ID: "org-abc" }, opened);
    expect(await main(["smoke"], malformed)).toBe(2);
    expect(malformed.printed[0]).toContain("org_ followed by letters and digits");
    const disguised = context({ PROXY_URL: "http://127.0.0.1:4100@proxy.test", PROXY_SERVICE_CREDENTIAL: "credential", CLERK_ORGANIZATION_ID: "" }, opened);
    expect(await main(["smoke"], disguised)).toBe(2);
    expect(disguised.printed[0]).toContain("Set PROXY_URL to a URL without a user name, password, query or fragment");
    for (const proxyURL of ["http://127.0.0.1?debug=1", "http://127.0.0.1?", "http://127.0.0.1#"]) {
      const queried = context({ PROXY_URL: proxyURL, PROXY_SERVICE_CREDENTIAL: "credential" }, opened);
      expect(await main(["smoke"], queried)).toBe(2);
      expect(queried.printed[0]).toContain("query or fragment");
    }
    expect(opened).toEqual([]);
  });

  it("hands the stack the given Clerk organization for a deployed wisp-proxy, and a new one for a local proxy", async () => {
    const opened: StackProxy[] = [];
    expect(await main(["smoke"], context({ PROXY_URL: "https://proxy.test/", PROXY_SERVICE_CREDENTIAL: "credential", CLERK_ORGANIZATION_ID: "org_eval1" }, opened))).toBe(2);
    expect(await main(["smoke"], context({ PROXY_URL: "http://127.0.0.1:4100", PROXY_SERVICE_CREDENTIAL: "credential", CLERK_ORGANIZATION_ID: "" }, opened))).toBe(2);
    expect(await main(["smoke"], context({ PROXY_URL: "http://127.0.0.1", PROXY_SERVICE_CREDENTIAL: "credential" }, opened))).toBe(2);
    expect(opened).toEqual([
      { url: "https://proxy.test", credential: "credential", attestation: "on", clerkOrganizationID: "org_eval1" },
      { url: "http://127.0.0.1:4100", credential: "credential", attestation: "off", clerkOrganizationID: expect.stringMatching(/^org_[0-9a-f]{24}$/) },
      { url: "http://127.0.0.1", credential: "credential", attestation: "off", clerkOrganizationID: expect.stringMatching(/^org_[0-9a-f]{24}$/) },
    ]);
  });
});
