import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  consoleLinkRequestSchema,
  memberDecisionRequestSchema,
  organizationRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { runCLI } from "../src/cliCommands.js";
import { generateEnrollmentKeyPair } from "../src/enrollment.js";
import { fingerprintOfPublicKey } from "../src/onboarding.js";
import { publicKeyOf } from "../src/signedRequests.js";

const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const keyID = "k".repeat(22);
const local = ["--verification", "off", "--service", "http://127.0.0.1:8787"];

let directory: string;
let answers: Record<string, { status: number; body?: unknown }>;
let inner: ReturnType<typeof vi.fn<typeof fetch>>;

async function run(args: string[], confirm = true, failing = false) {
  let stdout = "";
  let stderr = "";
  inner = vi.fn<typeof fetch>(async (url) => {
    const answer = answers[new URL(String(url)).pathname] ?? {
      status: 404,
      body: { error: "routeNotFound" },
    };
    if (answer.body === undefined) {
      return new Response(null, { status: answer.status });
    }
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  });
  let fetcher: typeof fetch = sealedFetch(inner);
  if (failing) {
    fetcher = async () => {
      throw new TypeError("fetch failed");
    };
  }
  const code = await runCLI([...args, "--directory", directory, ...local], {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    confirm: async () => confirm,
    fetch: fetcher,
  });
  return { code, stdout, stderr };
}

function sent(path: string): unknown {
  const call = inner.mock.calls.find(
    ([url]) => new URL(String(url)).pathname === path,
  );
  return JSON.parse(String(call?.[1]?.body));
}

function file(name: string): string {
  return join(directory, name);
}

beforeEach(() => {
  directory = join(mkdtempSync(join(tmpdir(), "embed-init-")), ".wisp-embed");
  answers = {
    "/v1/organization-requests": {
      status: 201,
      body: { organizationID, keyID },
    },
    "/v1/console-links": { status: 204 },
    "/v1/member-decisions": { status: 204 },
  };
});

describe("embed-server init", () => {
  it("creates the keys and the first API key on this machine, sends the request and saves the answer", async () => {
    const result = await run(["init", "--name", "Acme"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("BEGIN PRIVATE KEY");
    expect(existsSync(file("recovery-key.pem"))).toBe(false);
    const request = organizationRequestSchema.parse(
      sent("/v1/organization-requests"),
    );
    const enrollmentPublicKey = publicKeyOf(
      readFileSync(file("enrollment-key.pem"), "utf8"),
    );
    expect(request).toMatchObject({
      name: "Acme",
      enrollmentPublicKey,
      recoveryPublicKey: publicKeyOf(result.stdout),
    });
    expect(readFileSync(file("recovery-key.pub"), "utf8")).toBe(`${request.recoveryPublicKey}\n`);
    expect(readFileSync(file("api-key"), "utf8")).toBe(
      `wek_${keyID}_${request.apiKeySecret}\n`,
    );
    expect(JSON.parse(readFileSync(file("organization.json"), "utf8"))).toEqual(
      { organizationID, serviceURL: "http://127.0.0.1:8787" },
    );
    expect(existsSync(file("api-key-secret"))).toBe(false);
    for (const name of [
      "enrollment-key.pem",
      "recovery-key.pub",
      "api-key",
      "organization.json",
    ]) {
      expect(statSync(file(name)).mode & 0o777).toBe(0o600);
    }
    expect(result.stderr).toContain(
      fingerprintOfPublicKey(enrollmentPublicKey),
    );
    expect(result.stderr).not.toContain(request.apiKeySecret);
  });

  it("sends nothing and keeps no file until the admin confirms the recovery key is stored offline", async () => {
    const declined = await run(["init", "--name", "Acme"], false);
    expect(declined.code).toBe(1);
    expect(declined.stderr).toMatch(/Nothing was sent/);
    expect(inner).not.toHaveBeenCalled();
    expect(existsSync(file("enrollment-key.pem"))).toBe(false);
    expect((await run(["init", "--name", "Acme"])).code).toBe(0);
  });

  it("writes the recovery private key to --recovery-out instead of printing it", async () => {
    const offline = join(directory, "..", "offline-recovery.pem");
    const result = await run(["init", "--name", "Acme", "--recovery-out", offline]);
    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(organizationRequestSchema.parse(sent("/v1/organization-requests")).recoveryPublicKey).toBe(publicKeyOf(readFileSync(offline, "utf8")));
  });

  it("sends the same keys and secret again after a lost answer", async () => {
    expect((await run(["init", "--name", "Acme"], true, true)).code).toBe(1);
    const secret = readFileSync(file("api-key-secret"), "utf8");
    const enrollment = readFileSync(file("enrollment-key.pem"), "utf8");
    answers["/v1/organization-requests"] = {
      status: 200,
      body: { organizationID, keyID },
    };
    expect((await run(["init", "--name", "Acme"])).code).toBe(0);
    const request = organizationRequestSchema.parse(
      sent("/v1/organization-requests"),
    );
    expect(request.apiKeySecret).toBe(secret);
    expect(request.enrollmentPublicKey).toBe(publicKeyOf(enrollment));
    expect(readFileSync(file("api-key"), "utf8")).toBe(
      `wek_${keyID}_${secret}\n`,
    );
  });

  it("refuses a folder that already holds an Organization or a part of the init files", async () => {
    expect((await run(["init", "--name", "Acme"])).code).toBe(0);
    expect((await run(["init", "--name", "Acme"])).stderr).toMatch(
      /already holds an Organization/,
    );
    directory = join(mkdtempSync(join(tmpdir(), "embed-init-")), ".wisp-embed");
    expect((await run(["init", "--name", "Acme"], true, true)).code).toBe(1);
    rmSync(file("api-key-secret"));
    expect((await run(["init", "--name", "Acme"])).stderr).toMatch(
      /already exist without the other init files/,
    );
  });

  it("asks for a name", async () => {
    expect((await run(["init"])).stderr).toBe(
      'Error: Give the Organization name: embed-server init --name "Acme"\n',
    );
  });
});

describe("embed-server link-console and the Member commands", () => {
  beforeEach(() => {
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      file("enrollment-key.pem"),
      generateEnrollmentKeyPair().privateKey,
      { mode: 0o600 },
    );
    writeFileSync(
      file("organization.json"),
      JSON.stringify({ organizationID, serviceURL: "http://127.0.0.1:8787" }),
    );
  });

  it("links the Clerk Organization and approves the first Member, after a confirmation", async () => {
    const result = await run([
      "link-console",
      "org_acme",
      "--member",
      "user_alice",
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(
      "First Member:       user_alice (Clerk user ID)",
    );
    expect(
      consoleLinkRequestSchema.options[0].parse(sent("/v1/console-links")),
    ).toMatchObject({
      organizationID,
      clerkOrganizationID: "org_acme",
      memberUserID: "user_alice",
    });
  });

  it("changes nothing without a yes, and asks for both IDs", async () => {
    expect(
      await run(["link-console", "org_acme", "--member", "user_alice"], false),
    ).toMatchObject({ code: 1 });
    expect(inner).not.toHaveBeenCalled();
    expect((await run(["link-console", "org_acme"])).stderr).toMatch(
      /Give both IDs/,
    );
  });

  it("refuses --yes on the commands that give access", async () => {
    expect((await run(["link-console", "org_acme", "--member", "user_alice", "--yes"])).stderr).toMatch(/never takes --yes/);
    expect((await run(["approve-member", "user_bob", "--yes"])).stderr).toMatch(/never takes --yes/);
    expect(inner).not.toHaveBeenCalled();
  });

  it("approves and removes a Member", async () => {
    expect((await run(["approve-member", "user_bob"])).stderr).toContain(
      "The Member is approved.",
    );
    expect(
      memberDecisionRequestSchema.options[0].parse(sent("/v1/member-decisions")),
    ).toMatchObject({ memberUserID: "user_bob", decision: "approve" });
    expect((await run(["remove-member", "user_bob"])).stderr).toContain(
      "The Member is removed.",
    );
    expect(
      memberDecisionRequestSchema.options[0].parse(sent("/v1/member-decisions")).decision,
    ).toBe("remove");
  });

  it("asks for the Member ID and a confirmation", async () => {
    expect((await run(["approve-member"])).stderr).toMatch(
      /Give the Clerk user ID/,
    );
    expect((await run(["approve-member", "user_bob"], false)).code).toBe(1);
  });
});
