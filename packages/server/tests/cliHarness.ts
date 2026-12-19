import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { runCLI } from "../src/cliCommands.js";
import { generateEnrollmentKeyPair } from "../src/enrollment.js";

export const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
export const keyID = "k".repeat(22);
export const secret = `wek_${keyID}_${"s".repeat(43)}`;
export const pending = {
  keyID,
  name: "ci deploy",
  assistantIDs: null,
  createdByMember: "user_alice",
  createdAt: "2026-12-02T10:00:00.000Z",
  pendingUntil: "2026-12-03T10:00:00.000Z",
};

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

export let directory: string;
export interface Reply {
  status: number;
  body?: unknown;
}

export let answers: Record<string, Reply | (() => Reply)>;
export let inner: ReturnType<typeof vi.fn<typeof fetch>>;
export let asked: string[] = [];

export function service() {
  inner = vi.fn<typeof fetch>(async (url, init) => {
    const { pathname } = new URL(String(url));
    let answer = answers[`${init?.method ?? "GET"} ${pathname}`] ?? answers[pathname] ?? {
      status: 404,
      body: { error: "routeNotFound" },
    };
    if (typeof answer === "function") {
      answer = answer();
    }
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

export async function run(args: string[], confirm = true): Promise<Run> {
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
      confirm: async (question) => {
        asked.push(question);
        return confirm;
      },
      fetch: service(),
    },
  );
  return { code, stdout, stderr };
}

export function sent(path: string): unknown {
  const call = inner.mock.calls.find(
    ([url]) => new URL(String(url)).pathname === path,
  );
  return JSON.parse(String(call?.[1]?.body));
}

export function resetCLI(): void {
  asked = [];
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
}
