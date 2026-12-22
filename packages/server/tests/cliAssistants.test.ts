import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runCLI } from "../src/cliCommands.js";
import { answers, asked, directory, inner, resetCLI, run } from "./cliHarness.js";

const assistantID = "b1f0c4a2-5d3e-4c1b-9a8f-2e7d6c5b4a39";
const path = `/v1/assistants/${assistantID}`;
const document = {
  name: "Docs helper",
  prompt: { template: "You help.", variables: [] },
  model: "fake-model",
  clientTools: [],
  limits: { tokensPerDay: 50000, tokensPerMonth: 1000000, concurrentTurns: 3 },
  retentionMinutes: 60,
  allowedOrigins: ["https://docs.example.com"],
  dictation: false,
};
const stored = { assistantID, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", document: { ...document, access: "noBackend", publicAccess: false }, modelWithdrawal: null };

function requests(): { method: string; path: string; search: string; authorization: string; body: unknown }[] {
  return inner.mock.calls.map(([url, init]) => {
    const parsed = new URL(String(url));
    let body: unknown;
    if (typeof init?.body === "string" && init.body !== "") {
      body = JSON.parse(init.body);
    }
    return { method: init?.method ?? "GET", path: parsed.pathname, search: parsed.search, authorization: new Headers(init?.headers).get("authorization") ?? "", body };
  });
}

function writes(): ReturnType<typeof requests> {
  return requests().filter((request) => request.method !== "GET");
}

beforeEach(() => {
  resetCLI();
  writeFileSync(join(directory, "api-key"), "wek_api_secret\n");
  answers[path] = { status: 200, body: stored };
});

describe("embed-server Assistant commands", () => {
  it("lists the Assistants with their access, escaping what the service sends", async () => {
    answers["/v1/assistants"] = { status: 200, body: { assistants: [stored, { ...stored, assistantID: "a2", document: { ...document, name: "Sup\u001bport", access: "endUser" } }] } };
    const result = await run(["assistants"]);
    expect(result).toMatchObject({ code: 0, stdout: `${assistantID}  Docs helper  noBackend, public access suspended\na2  Sup\\u{1b}port  backend\n` });
    expect(requests()[0]?.authorization).toBe("Bearer wek_api_secret");
  });

  it("says when there is no Assistant, and prints one Assistant as JSON", async () => {
    answers["/v1/assistants"] = { status: 200, body: { assistants: [] } };
    expect(await run(["assistants"])).toMatchObject({ code: 0, stdout: "", stderr: "The Organization has no Assistant.\n" });
    const read = await run(["assistant", assistantID]);
    expect(JSON.parse(read.stdout)).toEqual(stored);
  });

  it("creates an Assistant without a backend suspended, prints only its ID on stdout, and says how to turn it on", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify(document));
    answers["POST /v1/assistants"] = { status: 201, body: stored };
    const result = await run(["create-assistant", "--file", file, "--access", "noBackend"]);
    expect(result).toMatchObject({ code: 0, stdout: `${assistantID}\n` });
    expect(result.stderr).toContain(`embed-server restore-assistant ${assistantID}`);
    expect(writes()).toEqual([expect.objectContaining({ method: "POST", path: "/v1/assistants", body: { ...document, access: "noBackend", publicAccess: false } })]);
  });

  it("keeps the document's own access but always starts it suspended, and refuses a bad file or mode", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify({ ...document, access: "noBackend", publicAccess: true }));
    answers["POST /v1/assistants"] = { status: 201, body: stored };
    const created = await run(["create-assistant", "--file", file]);
    expect(created.stderr).toContain("Created Docs helper (noBackend, public access suspended).\n");
    expect(writes()[0]?.body).toMatchObject({ access: "noBackend", publicAccess: false });
    writeFileSync(file, "[]");
    expect((await run(["create-assistant", "--file", file])).stderr).toBe(`Error: ${file} is not a JSON object\n`);
    expect((await run(["create-assistant", "--file", file, "--access", "public"])).code).toBe(1);
    expect((await run(["create-assistant"])).stderr).toContain("--file <path>");
  });

  it("shows each issue of a refused document, and the meaning of a known refusal", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify(document));
    answers["POST /v1/assistants"] = { status: 400, body: { error: "invalidRequest", issues: [{ path: "limits.tokensPerDay", message: "An Assistant without a backend needs tokensPerDay" }] } };
    const refused = await run(["create-assistant", "--file", file, "--access", "noBackend"]);
    expect(refused).toMatchObject({ code: 1, stdout: "" });
    expect(refused.stderr).toBe("Error: The service refused the document:\n  limits.tokensPerDay: An Assistant without a backend needs tokensPerDay\n");
    answers[path] = { status: 404, body: { error: "assistantNotFound" } };
    expect((await run(["assistant", assistantID])).stderr).toBe("Error: No Assistant has this ID in the Organization (assistantNotFound)\n");
  });

  it("says the Assistant may exist when the answer to a creation is lost", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify(document));
    answers["POST /v1/assistants"] = () => {
      throw new TypeError("network down");
    };
    const result = await run(["create-assistant", "--file", file]);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toMatch(/^Error: The service did not answer \(\w+\)\. The Assistant may exist: run embed-server assistants before you create it again\n$/);
  });

  it("says the Assistant may exist after a creation answer it cannot read, and sends the creation once", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify(document));
    const replies = [
      { status: 201, said: "The service answered with a body the CLI cannot read" },
      { status: 201, body: { unexpected: true }, said: "The service answered that it created the Assistant, but the CLI cannot read the answer" },
    ];
    for (const { said, ...reply } of replies) {
      answers["POST /v1/assistants"] = reply;
      const result = await run(["create-assistant", "--file", file]);
      expect([result.code, result.stderr]).toEqual([1, `Error: ${said}. The Assistant may exist: run embed-server assistants before you create it again\n`]);
      expect(writes().map((request) => request.method)).toEqual(["POST"]);
    }
  });

  it("names a document file that is not JSON, and shows a missing budget as none before restore asks", async () => {
    const file = join(directory, "bad.json");
    writeFileSync(file, "{ name");
    const bad = await run(["create-assistant", "--file", file]);
    expect([bad.code, bad.stderr.startsWith(`Error: ${file} is not valid JSON (SyntaxError: `)]).toEqual([1, true]);
    answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, limits: { tokensPerMonth: 1000000, attachmentBytesPerDay: 50000000 } } } };
    answers[`PUT ${path}/public-access`] = { status: 200, body: { ...stored, document: { ...stored.document, publicAccess: true } } };
    expect((await run(["restore-assistant", assistantID])).stderr).toContain("Budgets: no cap tokens a day, 1000000 tokens a month, no cap concurrent Turns\nAttachments: 50000000 bytes a day, no cap concurrent document reads\nDictation: off\n");
  });

  it("shows the dictation allowance before restore asks, when dictation is on", async () => {
    answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, dictation: true, limits: { dictationSecondsPerDay: 3600 } } } };
    answers[`PUT ${path}/public-access`] = { status: 200, body: { ...stored, document: { ...stored.document, publicAccess: true } } };
    expect((await run(["restore-assistant", assistantID])).stderr).toContain("concurrent document reads\nDictation: 3600 seconds a day, realtime off\n");
    answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, dictation: true, realtimeDictation: true, limits: {} } } };
    expect((await run(["restore-assistant", assistantID])).stderr).toContain("Dictation: no cap seconds a day, realtime on\n");
    answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, dictation: undefined } } };
    expect((await run(["restore-assistant", assistantID])).stderr).toContain("Dictation: unknown, the service did not say\n");
  });

  it("says the service answered a body it cannot read, for the list and for an Assistant", async () => {
    answers["GET /v1/assistants"] = { status: 200 };
    answers[path] = { status: 200, body: { assistantID } };
    const error = "Error: The service answered with a body the CLI cannot read\n";
    expect([(await run(["assistants"])).stderr, (await run(["suspend-assistant", assistantID, "--yes"])).stderr]).toEqual([error, error]);
    expect(writes()).toEqual([]);
  });

  it("fails a read whose answer cannot be read, and reads again after a switch whose answer cannot be read", async () => {
    answers[path] = { status: 200 };
    expect(await run(["assistant", assistantID])).toMatchObject({ code: 1, stdout: "", stderr: "Error: The service answered with a body the CLI cannot read\n" });
    answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, publicAccess: true } } };
    answers[`PUT ${path}/public-access`] = { status: 200 };
    const suspended = await run(["suspend-assistant", assistantID, "--yes"]);
    expect([suspended.code, suspended.stderr]).toEqual([1, "Assistant: Docs helper (b1f0c4a2-5d3e-4c1b-9a8f-2e7d6c5b4a39)\nError: Public access did not change: The service answered with a body the CLI cannot read. Run the command again\n"]);
  });

  it("reads the Assistant again after a server error, and refuses an Assistant without updatedAt", async () => {
    let writes = 0;
    answers[`PUT ${path}/public-access`] = () => {
      writes += 1;
      answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, publicAccess: true } } };
      return { status: 504 };
    };
    const restored = await run(["restore-assistant", assistantID]);
    expect([restored.code, restored.stderr.endsWith("Public access of Docs helper is on.\n"), writes]).toEqual([0, true, 1]);
    const { updatedAt: _updatedAt, ...withoutVersion } = stored;
    answers[path] = { status: 200, body: withoutVersion };
    expect((await run(["restore-assistant", assistantID])).stderr).toBe("Error: The service answered with a body the CLI cannot read\n");
  });

  it("says a request was not sent when the channel refuses it before sending", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify(document));
    let stderr = "";
    const code = await runCLI(["create-assistant", "--file", file, "--directory", directory, "--verification", "off"], {
      stdout: () => undefined,
      stderr: (text) => {
        stderr += text;
      },
      confirm: async () => true,
      fetch: async () => {
        throw new TypeError("offline");
      },
    });
    expect([code, stderr]).toEqual([1, "Error: The request was not sent (channelFailed)\n"]);
  });

  it("reads the API key from --api-key-file, and needs one", async () => {
    const other = join(directory, "other-key");
    writeFileSync(other, "wek_other\n");
    answers["/v1/assistants"] = { status: 200, body: { assistants: [] } };
    await run(["assistants", "--api-key-file", other]);
    expect(requests()[0]?.authorization).toBe("Bearer wek_other");
    expect((await run(["assistants", "--api-key-file", join(directory, "missing")])).stderr).toContain("Give its file with --api-key-file");
  });

  it("restores public access through its own route after a confirmation, and suspends it again", async () => {
    answers[`PUT ${path}/public-access`] = { status: 200, body: { ...stored, document: { ...stored.document, publicAccess: true } } };
    const restored = await run(["restore-assistant", assistantID]);
    expect(restored).toMatchObject({ code: 0, stdout: "" });
    expect(restored.stderr).toContain("Public access of Docs helper is on.");
    expect(restored.stderr).toContain("Allowed origins: https://docs.example.com\nBudgets: 50000 tokens a day, 1000000 tokens a month, 3 concurrent Turns\n");
    expect(asked[0]).toContain("Turn on public access?");
    expect(writes()).toEqual([expect.objectContaining({ method: "PUT", path: `${path}/public-access`, search: "?ifUpdatedAt=2026-12-02T00%3A00%3A00.000Z", body: { publicAccess: true } })]);
    answers[path] = { status: 200, body: { ...stored, document: { ...stored.document, publicAccess: true } } };
    const suspended = await run(["suspend-assistant", assistantID, "--yes"]);
    expect([suspended.stderr.includes("is suspended."), suspended.stderr.includes("Allowed origins")]).toEqual([true, false]);
    expect(writes()).toEqual([expect.objectContaining({ method: "PUT", search: "", body: { publicAccess: false } })]);
  });

  it("changes nothing when public access is already there, when the question is declined, for an Assistant with a backend, or for restore with --yes", async () => {
    expect((await run(["suspend-assistant", assistantID])).stderr).toBe("Public access of Docs helper is already suspended. Nothing changed.\n");
    expect(await run(["restore-assistant", assistantID], false)).toMatchObject({ code: 1 });
    expect((await run(["restore-assistant", assistantID, "--yes"])).stderr).toBe("Error: restore-assistant gives access, so it never takes --yes: read what you approve and answer the question.\n");
    answers[path] = { status: 200, body: { ...stored, document: { ...document, access: "endUser" } } };
    expect((await run(["restore-assistant", assistantID])).stderr).toContain("has a backend");
    expect((await run(["restore-assistant"])).stderr).toContain("embed-server restore-assistant <assistantID>");
    expect(writes()).toEqual([]);
  });

  it("reads the Assistant again after a conflict or a lost answer, and succeeds only if public access moved", async () => {
    const on = { ...stored, document: { ...stored.document, publicAccess: true } };
    answers[path] = { status: 200, body: on };
    answers[`PUT ${path}/public-access`] = { status: 409, body: { error: "assistantChanged" } };
    expect((await run(["suspend-assistant", assistantID, "--yes"])).stderr).toBe(`Assistant: Docs helper (${assistantID})\nError: Public access did not change: The Assistant changed since it was read (assistantChanged). Run the command again\n`);
    let reads = 0;
    answers[path] = () => {
      reads += 1;
      if (reads > 1) {
        return { status: 200, body: stored };
      }
      return { status: 200, body: on };
    };
    answers[`PUT ${path}/public-access`] = () => {
      throw new TypeError("network down");
    };
    expect((await run(["suspend-assistant", assistantID, "--yes"])).stderr).toContain("Public access of Docs helper is suspended.");
    expect(reads).toBe(2);
    answers[path] = { status: 200, body: on };
    expect((await run(["suspend-assistant", assistantID, "--yes"])).stderr).toMatch(/Error: Public access did not change: The service did not answer \(\w+\)\. Run the command again\n$/);
    reads = 0;
    answers[path] = () => {
      reads += 1;
      if (reads > 1) {
        throw new TypeError("network down");
      }
      return { status: 200, body: on };
    };
    expect((await run(["suspend-assistant", assistantID, "--yes"])).stderr).toMatch(new RegExp(`Error: The service did not answer \\(\\w+\\), and the Assistant could not be read again: public access may have changed\\. Check it with embed-server assistant ${assistantID}\\n$`));
    answers[path] = { status: 200, body: on };
    answers[`PUT ${path}/public-access`] = { status: 400, body: { error: "invalidRequest", issues: [{ path: "publicAccess", message: "publicAccess is set only on an Assistant without a backend" }] } };
    expect((await run(["suspend-assistant", assistantID, "--yes"])).stderr).toContain("Error: The service refused the change:\n  publicAccess: publicAccess is set only on an Assistant without a backend\n");
  });

  it("sends no public access for an Assistant with a backend, even from a document that has one", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify({ ...document, access: "noBackend", publicAccess: false }));
    answers["POST /v1/assistants"] = { status: 201, body: { ...stored, document } };
    await run(["create-assistant", "--file", file, "--access", "endUser"]);
    expect(writes()[0]?.body).toEqual({ ...document, access: "endUser" });
  });

  it("creates an Assistant with a backend and a Browser Key, without public access, and lists its mode", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify({ ...document, access: "noBackend", publicAccess: true }));
    answers["POST /v1/assistants"] = { status: 201, body: { ...stored, document: { ...document, access: "browserKey" } } };
    const result = await run(["create-assistant", "--file", file, "--access", "browserKey"]);
    expect(writes()[0]?.body).toEqual({ ...document, access: "browserKey" });
    expect(result.stderr).toContain("(backend and Browser Key)");
    expect((await run(["create-assistant", "--file", file, "--access", "browserkey"])).stderr).toContain("--access is endUser, browserKey or noBackend");
  });

  it("sends public access as written when the document gives no mode, so the service refuses it instead of creating an Assistant with a backend", async () => {
    const file = join(directory, "assistant.json");
    writeFileSync(file, JSON.stringify({ ...document, publicAccess: true }));
    answers["POST /v1/assistants"] = { status: 400, body: { error: "invalidRequest", issues: [{ path: "publicAccess", message: "publicAccess is set only on an Assistant without a backend" }] } };
    const result = await run(["create-assistant", "--file", file]);
    expect(writes()[0]?.body).toEqual({ ...document, publicAccess: true });
    expect([result.code, result.stderr]).toEqual([1, "Error: The service refused the document:\n  publicAccess: publicAccess is set only on an Assistant without a backend\n"]);
  });
});
