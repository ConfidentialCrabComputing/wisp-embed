import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { confirmed, readConnection } from "./cliSettings.js";
import type { CLIOutput, CLIValues } from "./cliSettings.js";
import { shown } from "./cliText.js";
import { createServerClient } from "./serverClient.js";
import type { ServerClient, ServerRequest } from "./serverClient.js";

interface StoredAssistant {
  assistantID: string;
  updatedAt: string;
  document: {
    name: string;
    access?: string;
    publicAccess?: boolean;
    allowedOrigins?: string[];
    dictation?: boolean;
    realtimeDictation?: boolean;
    limits?: { tokensPerDay?: number; tokensPerMonth?: number; concurrentTurns?: number; attachmentBytesPerDay?: number; concurrentDocumentReads?: number; dictationSecondsPerDay?: number };
  };
}

interface Issue {
  path: string;
  message: string;
}

const refusals: Record<string, string> = {
  accessModeImmutable: "The access mode is set when the Assistant is created and cannot change",
  assistantChanged: "The Assistant changed since it was read",
  assistantNotFound: "No Assistant has this ID in the Organization",
  organizationPendingApproval: "Wisp has not approved the Organization yet",
  unauthenticated: "The service did not accept the API key",
  forbidden: "The API key cannot do this",
};

const unreadable = "The service answered with a body the CLI cannot read";
const mayExist = "The Assistant may exist: run embed-server assistants before you create it again";

class AnswerLost extends Error {}

class Refused extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function openClient(values: CLIValues, output: CLIOutput): ServerClient {
  const connection = readConnection(values, output);
  let keyFile = join(connection.directory, "api-key");
  if (typeof values["api-key-file"] === "string") {
    keyFile = values["api-key-file"];
  }
  if (!existsSync(keyFile)) {
    throw new Error(`No API key in ${keyFile}. Give its file with --api-key-file`);
  }
  return createServerClient({
    serviceURL: connection.serviceURL,
    apiKey: readFileSync(keyFile, "utf8").trim(),
    verification: connection.verification,
    fetch: connection.fetch,
  });
}

async function withClient(values: CLIValues, output: CLIOutput, work: (client: ServerClient) => Promise<number>): Promise<number> {
  const client = openClient(values, output);
  try {
    return await work(client);
  } finally {
    client.close();
  }
}

function refusalOf(status: number, body: unknown, refused: string): Refused {
  const answer = (body ?? {}) as { error?: unknown; issues?: Issue[] };
  const code = String(answer.error ?? `HTTP ${status}`);
  if (Array.isArray(answer.issues)) {
    const lines = answer.issues.map((issue) => `  ${shown(String(issue.path))}: ${shown(String(issue.message))}`);
    return new Refused(`The service refused the ${refused}:\n${lines.join("\n")}`, code, status);
  }
  return new Refused(`${refusals[code] ?? "The service refused the request"} (${shown(code)})`, code, status);
}

async function call(client: ServerClient, request: ServerRequest, expected: number, refused = "document"): Promise<unknown> {
  const answer = await client.request(request);
  if (!(answer instanceof Response)) {
    if (["requestRejected", "responseLost", "streamBroken"].includes(answer.failure)) {
      throw new AnswerLost(`The service did not answer (${answer.failure})`);
    }
    throw new Error(`The request was not sent (${answer.failure})`);
  }
  let body: unknown;
  let readable = true;
  try {
    body = await answer.json();
  } catch {
    readable = false;
  }
  if (answer.status !== expected) {
    throw refusalOf(answer.status, body, refused);
  }
  if (!readable) {
    throw new AnswerLost(unreadable);
  }
  return body;
}

function itemPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}`;
}

function publicState(document: StoredAssistant["document"]): string {
  if (document.access === "browserKey") {
    return "backend and Browser Key";
  }
  if (document.access !== "noBackend") {
    return "backend";
  }
  if (document.publicAccess === true) {
    return "noBackend, public access on";
  }
  return "noBackend, public access suspended";
}

function needID(assistantID: string | undefined, command: string): string {
  if (!assistantID) {
    throw new Error(`Give the Assistant ID: embed-server ${command} <assistantID>`);
  }
  return assistantID;
}

export async function listAssistantsCommand(values: CLIValues, output: CLIOutput): Promise<number> {
  return withClient(values, output, async (client) => {
    const listed = (await call(client, { method: "GET", path: "/v1/assistants" }, 200)) as { assistants?: unknown } | undefined;
    const assistants = listed?.assistants;
    if (!Array.isArray(assistants) || !assistants.every(isStoredAssistant)) {
      throw new Error(unreadable);
    }
    if (assistants.length === 0) {
      output.stderr("The Organization has no Assistant.\n");
    }
    for (const assistant of assistants) {
      output.stdout(`${shown(assistant.assistantID)}  ${shown(assistant.document.name)}  ${publicState(assistant.document)}\n`);
    }
    return 0;
  });
}

export async function readAssistantCommand(assistantID: string | undefined, values: CLIValues, output: CLIOutput): Promise<number> {
  const target = needID(assistantID, "assistant");
  return withClient(values, output, async (client) => {
    const assistant = await call(client, { method: "GET", path: itemPath(target) }, 200);
    output.stdout(`${JSON.stringify(assistant, null, 2)}\n`);
    return 0;
  });
}

function readDocument(file: string | boolean | undefined, access: string | boolean | undefined): Record<string, unknown> {
  if (typeof file !== "string") {
    throw new Error("Give the document with --file <path>: the JSON of the Assistant");
  }
  const text = readFileSync(file, "utf8");
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON (${String(error)})`, { cause: error });
  }
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    throw new Error(`${file} is not a JSON object`);
  }
  const created = { ...(document as Record<string, unknown>) };
  if (access !== undefined) {
    if (access !== "endUser" && access !== "browserKey" && access !== "noBackend") {
      throw new Error("--access is endUser, browserKey or noBackend");
    }
    created.access = access;
  }
  if (created.access === "noBackend") {
    created.publicAccess = false;
  }
  if (created.access === "endUser" || created.access === "browserKey") {
    delete created.publicAccess;
  }
  return created;
}

function isStoredAssistant(body: unknown): body is StoredAssistant {
  if (typeof body !== "object" || body === null) {
    return false;
  }
  const { assistantID, updatedAt, document } = body as { assistantID?: unknown; updatedAt?: unknown; document?: unknown };
  if (typeof assistantID !== "string" || typeof updatedAt !== "string" || typeof document !== "object" || document === null) {
    return false;
  }
  const { name, allowedOrigins } = document as { name?: unknown; allowedOrigins?: unknown };
  const origins = allowedOrigins === undefined || (Array.isArray(allowedOrigins) && allowedOrigins.every((origin) => typeof origin === "string"));
  return typeof name === "string" && origins;
}

export async function createAssistantCommand(values: CLIValues, output: CLIOutput): Promise<number> {
  const document = readDocument(values.file, values.access);
  return withClient(values, output, async (client) => {
    let created: unknown;
    try {
      created = await call(client, { method: "POST", path: "/v1/assistants", body: document }, 201);
    } catch (error) {
      if (error instanceof AnswerLost) {
        throw new Error(`${error.message}. ${mayExist}`, { cause: error });
      }
      throw error;
    }
    if (!isStoredAssistant(created)) {
      throw new Error(`The service answered that it created the Assistant, but the CLI cannot read the answer. ${mayExist}`);
    }
    output.stderr(`Created ${shown(created.document.name)} (${publicState(created.document)}).\n`);
    if (created.document.access === "noBackend" && created.document.publicAccess !== true) {
      output.stderr(`Public access is suspended. Turn it on with: embed-server restore-assistant ${shown(created.assistantID)}\n`);
    }
    output.stdout(`${shown(created.assistantID)}\n`);
    return 0;
  });
}

async function readStored(client: ServerClient, assistantID: string): Promise<StoredAssistant> {
  const assistant = await call(client, { method: "GET", path: itemPath(assistantID) }, 200);
  if (!isStoredAssistant(assistant)) {
    throw new Error(unreadable);
  }
  return assistant;
}

/*
 * Sets public access through its own route, which changes nothing else. An
 * answer that was lost, or a conflict, is checked by reading the Assistant
 * again: the command succeeds only if public access is where it was asked,
 * and otherwise says that it did not change.
 */
export async function publicAccessCommand(on: boolean, assistantID: string | undefined, values: CLIValues, output: CLIOutput): Promise<number> {
  let command = "suspend-assistant";
  let state = "suspended";
  let question = "Suspend public access? No page gets a new Session Token, and earlier tokens start no new Turn. Conversations stay, and a running Turn can still be stopped. [y/N] ";
  if (on) {
    command = "restore-assistant";
    state = "on";
    question = "Turn on public access? Pages on the allowed origins get Session Tokens and start Turns within the budgets. [y/N] ";
  }
  const target = needID(assistantID, command);
  return withClient(values, output, async (client) => {
    const stored = await readStored(client, target);
    if (stored.document.access !== "noBackend") {
      throw new Error(`${shown(stored.document.name)} has a backend: only an Assistant without a backend has public access`);
    }
    if ((stored.document.publicAccess === true) === on) {
      output.stderr(`Public access of ${shown(stored.document.name)} is already ${state}. Nothing changed.\n`);
      return 0;
    }
    output.stderr(`Assistant: ${shown(stored.document.name)} (${shown(stored.assistantID)})\n`);
    if (on) {
      const { allowedOrigins = [], dictation, realtimeDictation, limits = {} } = stored.document;
      output.stderr(`Allowed origins: ${allowedOrigins.map(shown).join(", ") || "none"}\n`);
      const budget = (value: number | undefined) => String(value ?? "no cap");
      output.stderr(`Budgets: ${budget(limits.tokensPerDay)} tokens a day, ${budget(limits.tokensPerMonth)} tokens a month, ${budget(limits.concurrentTurns)} concurrent Turns\n`);
      output.stderr(`Attachments: ${budget(limits.attachmentBytesPerDay)} bytes a day, ${budget(limits.concurrentDocumentReads)} concurrent document reads\n`);
      if (dictation === true) {
        let realtime = "realtime off";
        if (realtimeDictation === true) {
          realtime = "realtime on";
        }
        output.stderr(`Dictation: ${budget(limits.dictationSecondsPerDay)} seconds a day, ${realtime}\n`);
      } else if (dictation === false) {
        output.stderr("Dictation: off\n");
      } else {
        output.stderr("Dictation: unknown, the service did not say\n");
      }
    }
    if (!(await confirmed(values, output, question))) {
      output.stderr("Nothing changed.\n");
      return 1;
    }
    try {
      let path = `${itemPath(target)}/public-access`;
      if (on) {
        path += `?ifUpdatedAt=${encodeURIComponent(stored.updatedAt)}`;
      }
      await call(client, { method: "PUT", path, body: { publicAccess: on } }, 200, "change");
    } catch (error) {
      const unsure = error instanceof AnswerLost || (error instanceof Refused && (error.code === "assistantChanged" || error.status >= 500));
      if (!unsure) {
        throw error;
      }
      let reread: StoredAssistant;
      try {
        reread = await readStored(client, target);
      } catch (lost) {
        throw new Error(`${error.message}, and the Assistant could not be read again: public access may have changed. Check it with embed-server assistant ${shown(target)}`, { cause: lost });
      }
      if (reread.document.publicAccess !== on) {
        throw new Error(`Public access did not change: ${error.message}. Run the command again`, { cause: error });
      }
    }
    output.stderr(`Public access of ${shown(stored.document.name)} is ${state}.\n`);
    return 0;
  });
}
