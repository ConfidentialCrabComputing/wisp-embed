import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrollmentRotationRequestSchema,
  keyDecisionRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { runCLI } from "../src/cliCommands.js";
import { defaultServiceURL } from "../src/cliUsage.js";
import { generateEnrollmentKeyPair } from "../src/enrollment.js";
import { publicKeyOf } from "../src/signedRequests.js";

const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const keyID = "k".repeat(22);
const secret = `wek_${keyID}_${"s".repeat(43)}`;
const pending = {
  keyID,
  name: "ci deploy",
  assistantIDs: null,
  createdByMember: "user_alice",
  createdAt: "2026-12-02T10:00:00.000Z",
  pendingUntil: "2026-12-03T10:00:00.000Z",
};

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

let directory: string;
let answers: Record<string, { status: number; body?: unknown }>;
let inner: ReturnType<typeof vi.fn<typeof fetch>>;

function service() {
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
  return sealedFetch(inner);
}

async function run(args: string[], confirm = true): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const code = await runCLI(
    [...args, "--directory", directory, "--verification", "off"],
    {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      confirm: async () => confirm,
      fetch: service(),
    },
  );
  return { code, stdout, stderr };
}

function sent(path: string): unknown {
  const call = inner.mock.calls.find(
    ([url]) => new URL(String(url)).pathname === path,
  );
  return JSON.parse(String(call?.[1]?.body));
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "embed-cli-"));
  writeFileSync(
    join(directory, "enrollment-key.pem"),
    generateEnrollmentKeyPair().privateKey,
    { mode: 0o600 },
  );
  writeFileSync(
    join(directory, "organization.json"),
    JSON.stringify({ organizationID, serviceURL: "http://127.0.0.1:8787" }),
  );
  answers = {
    "/v1/pending-api-keys/read": { status: 200, body: pending },
    "/v1/pending-api-keys/decision": {
      status: 200,
      body: { ...pending, key: secret },
    },
    "/v1/enrollment-key-rotations": { status: 204 },
  };
});

describe("embed-server approve and reject", () => {
  it("shows the pending key from the service, then prints only the secret on stdout", async () => {
    const result = await run(["approve", keyID]);
    expect(result).toMatchObject({ code: 0, stdout: `${secret}\n` });
    expect(result.stderr).toContain(
      "Requested by:  user_alice (Clerk user ID)",
    );
    expect(result.stderr).toContain("every Assistant (full access)");
    expect(
      keyDecisionRequestSchema.parse(sent("/v1/pending-api-keys/decision"))
        .decision,
    ).toBe("approve");
  });

  it("lists the Assistants of a restricted key", async () => {
    answers["/v1/pending-api-keys/read"] = {
      status: 200,
      body: {
        ...pending,
        assistantIDs: ["b1f0c4a2-5d3e-4c1b-9a8f-2e7d6c5b4a39"],
      },
    };
    expect((await run(["approve", keyID])).stderr).toContain(
      "these Assistants: b1f0c4a2-5d3e-4c1b-9a8f-2e7d6c5b4a39",
    );
  });

  it("escapes control characters in what the service sends, and signs the name as sent", async () => {
    const name = "ci\nReach:         one Assistant\u001b[2K\u202e";
    answers["/v1/pending-api-keys/read"] = { status: 200, body: { ...pending, name } };
    answers["/v1/pending-api-keys/decision"] = { status: 200, body: { ...pending, name, key: secret } };
    const result = await run(["approve", keyID]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("Name:          ci\\u{a}Reach:         one Assistant\\u{1b}[2K\\u{202e}\n");
    expect(result.stderr.match(/^Reach:/gm)).toHaveLength(1);
    expect(result.stderr).not.toContain("\u001b");
    expect(keyDecisionRequestSchema.parse(sent("/v1/pending-api-keys/decision")).name).toBe(name);
  });

  it("writes the secret to a new file readable by its owner only", async () => {
    const out = join(directory, "api-key");
    const result = await run(["approve", keyID, "--out", out]);
    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(readFileSync(out, "utf8")).toBe(`${secret}\n`);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    expect(await run(["approve", keyID, "--out", out])).toMatchObject({
      code: 1,
      stderr: `Error: ${out} already exists\n`,
    });
  });

  it("removes the reserved output file when the approval is refused", async () => {
    const out = join(directory, "api-key");
    answers["/v1/pending-api-keys/decision"] = { status: 409, body: { error: "pendingKeyChanged" } };
    expect((await run(["approve", keyID, "--out", out])).code).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it("refuses --yes, since approving gives access", async () => {
    const result = await run(["approve", keyID, "--yes"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/never takes --yes/);
    expect(inner).not.toHaveBeenCalled();
  });

  it("refuses to turn verification off for a service that is not on this machine", async () => {
    const result = await run(["approve", keyID, "--service", "https://embed.example"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/only on localhost/);
    expect(inner).not.toHaveBeenCalled();
  });

  it("changes nothing when the admin does not confirm", async () => {
    const result = await run(["approve", keyID], false);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain("Nothing changed.");
    expect(
      inner.mock.calls.map(([url]) => new URL(String(url)).pathname),
    ).toEqual(["/v1/pending-api-keys/read"]);
  });

  it("rejects a key with a signed reject decision", async () => {
    answers["/v1/pending-api-keys/decision"] = { status: 204 };
    const result = await run(["reject", keyID]);
    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(result.stderr).toContain("The key is rejected.");
    expect(
      keyDecisionRequestSchema.parse(sent("/v1/pending-api-keys/decision"))
        .decision,
    ).toBe("reject");
  });

  it("reports a refusal with its error code", async () => {
    answers["/v1/pending-api-keys/read"] = {
      status: 404,
      body: { error: "apiKeyNotFound" },
    };
    expect(await run(["approve", keyID])).toMatchObject({
      code: 1,
      stderr: "Error: The service refused with HTTP 404 (apiKeyNotFound)\n",
    });
  });

  it("asks for a key ID and an Organization ID", async () => {
    expect((await run(["approve"])).stderr).toBe(
      "Error: Give the key ID: embed-server approve <keyID>\n",
    );
    writeFileSync(join(directory, "organization.json"), "{}");
    expect((await run(["approve", keyID])).stderr).toBe(
      "Error: Give the Organization ID with --organization, or put it in organization.json\n",
    );
    expect(
      (await run(["approve", keyID, "--organization", organizationID, "--service", "http://127.0.0.1:8787"]))
        .code,
    ).toBe(0);
  });
});

describe("embed-server recovery-key and rotate", () => {
  it("prints the recovery private key once and sends nothing until the admin confirms it is stored offline", async () => {
    const declined = await run(["recovery-key"], false);
    expect(declined.code).toBe(1);
    expect(declined.stderr).toMatch(/Nothing was sent/);
    expect(inner).not.toHaveBeenCalled();
    const result = await run(["recovery-key"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("BEGIN PRIVATE KEY");
    expect(existsSync(join(directory, "recovery-key.pem"))).toBe(false);
    const rotation = enrollmentRotationRequestSchema.parse(sent("/v1/enrollment-key-rotations"));
    expect(rotation).toMatchObject({ signer: "enrollment", enrollmentPublicKey: publicKeyOf(readFileSync(join(directory, "enrollment-key.pem"), "utf8")), revokeAllKeys: false });
    expect(rotation.recoveryPublicKey).toBe(publicKeyOf(result.stdout));
  });

  it("writes the recovery private key to the --out file instead, before the service stores its public key", async () => {
    const file = join(directory, "offline-recovery.pem");
    const result = await run(["recovery-key", "--out", file]);
    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(enrollmentRotationRequestSchema.parse(sent("/v1/enrollment-key-rotations")).recoveryPublicKey).toBe(publicKeyOf(readFileSync(file, "utf8")));
    expect((await run(["recovery-key", "--out", file])).stderr).toBe(`Error: ${file} already exists\n`);
  });

  it("removes the --out file when the service refuses, and keeps it when the answer is lost", async () => {
    const file = join(directory, "offline-recovery.pem");
    answers["/v1/enrollment-key-rotations"] = { status: 403, body: { error: "recoveryKeyLocked" } };
    expect(await run(["recovery-key", "--out", file])).toMatchObject({ code: 1, stderr: "Error: The service refused with HTTP 403 (recoveryKeyLocked)\n" });
    expect(existsSync(file)).toBe(false);
    let stderr = "";
    const lost = await runCLI(["recovery-key", "--out", file, "--directory", directory, "--verification", "off"], {
      stdout: () => undefined,
      stderr: (text) => {
        stderr += text;
      },
      confirm: async () => true,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(lost).toBe(1);
    expect(stderr).toMatch(/The request failed/);
    expect(readFileSync(file, "utf8")).toContain("BEGIN PRIVATE KEY");
  });

  it("replaces the enrollment private key on disk only after the service accepts the new public key", async () => {
    const file = join(directory, "enrollment-key.pem");
    const before = readFileSync(file, "utf8");
    const result = await run(["rotate", "--revoke-all", "--yes"]);
    expect(result.code).toBe(0);
    const after = readFileSync(file, "utf8");
    expect(after).not.toBe(before);
    const rotation = enrollmentRotationRequestSchema.parse(
      sent("/v1/enrollment-key-rotations"),
    );
    expect(rotation).toMatchObject({
      signer: "enrollment",
      enrollmentPublicKey: publicKeyOf(after),
      revokeAllKeys: true,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.next`)).toBe(false);
  });

  it("removes the new private key when the service refuses, so a second rotation can run", async () => {
    const file = join(directory, "enrollment-key.pem");
    const before = readFileSync(file, "utf8");
    answers["/v1/enrollment-key-rotations"] = {
      status: 403,
      body: { error: "organizationPendingApproval" },
    };
    expect((await run(["rotate", "--yes"])).code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(`${file}.next`)).toBe(false);
    answers["/v1/enrollment-key-rotations"] = { status: 204 };
    expect((await run(["rotate", "--yes"])).code).toBe(0);
    expect(readFileSync(file, "utf8")).not.toBe(before);
  });

  it("keeps the new private key aside when the outcome is unknown, and refuses a second rotation until it is resolved", async () => {
    const file = join(directory, "enrollment-key.pem");
    const before = readFileSync(file, "utf8");
    answers["/v1/enrollment-key-rotations"] = {
      status: 503,
      body: { error: "unavailable" },
    };
    expect((await run(["rotate", "--yes"])).code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(`${file}.next`)).toBe(true);
    const second = (await run(["rotate", "--yes"])).stderr;
    expect(second).toMatch(/enrollment-key\.pem\.next exists/);
    expect(second).toMatch(/404 apiKeyNotFound or 403 organizationPendingApproval, the service holds this key/);
    expect(second).toMatch(/only if it answers 401 unauthenticated while .* answers 404 or 403/);
  });

  it("signs with the recovery key when the enrollment key file is lost", async () => {
    const recovery = generateEnrollmentKeyPair();
    const recoveryFile = join(directory, "recovery-key.pem");
    writeFileSync(recoveryFile, recovery.privateKey);
    unlinkSync(join(directory, "enrollment-key.pem"));
    expect(
      (await run(["rotate", "--recovery-private-key", recoveryFile], true))
        .code,
    ).toBe(0);
    expect(
      enrollmentRotationRequestSchema.parse(
        sent("/v1/enrollment-key-rotations"),
      ).signer,
    ).toBe("recovery");
  });

  it("asks before it revokes every key, and changes nothing without a yes", async () => {
    const result = await run(["rotate", "--revoke-all"], false);
    expect(result).toMatchObject({ code: 1, stderr: "Nothing changed.\n" });
    expect(inner).not.toHaveBeenCalled();
  });
});

describe("embed-server usage", () => {
  it("prints the usage for an unknown command, and exits 0 only for --help", async () => {
    const unknown = await run(["unknown"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stdout).toContain("approve <keyID>");
    expect(unknown.stdout).toContain(defaultServiceURL);
    expect((await run(["--help"])).code).toBe(0);
  });
});
