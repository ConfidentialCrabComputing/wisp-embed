/*
 * Writes the Assistant of every case to an Organization of a deployed Embed
 * service: creates it, or updates the one with the same name. Run it once,
 * and again after a prompt, a tool or an origin changes. It never prints the key.
 *
 *   tsx scripts/provisionCases.ts <file with {"serviceURL", "apiKey"}> [extra allowed origin ...]
 */
import { readFileSync } from "node:fs";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import { caseAssistants } from "./caseAssistants.js";
import { send, uploadKnowledge } from "./provision.js";

const saved = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as { serviceURL: string; apiKey: string };
const allowedOrigins = ["http://localhost:5174", ...process.argv.slice(3)];
const server = createServerClient({ serviceURL: saved.serviceURL, apiKey: saved.apiKey });

const { assistants } = await send<{ assistants: { assistantID: string; document: { name: string; model: string } }[] }>(server, { method: "GET", path: "/v1/assistants" }, 200, "Listing the Assistants");
for (const found of caseAssistants) {
  const body = found.document(allowedOrigins);
  const existing = assistants.find((assistant) => assistant.document.name === found.name);
  let assistantID: string;
  let done = "updated";
  if (existing) {
    // A replacement must name the model: keep the Assistant's own unless <KEY>_MODEL picks another.
    body.model ??= existing.document.model;
    assistantID = existing.assistantID;
    await send(server, { method: "PUT", path: `/v1/assistants/${assistantID}`, body }, 200, `Updating "${found.name}"`);
  } else {
    assistantID = (await send<{ assistantID: string }>(server, { method: "POST", path: "/v1/assistants", body }, 201, `Creating "${found.name}"`)).assistantID;
    done = "created";
  }
  if (found.knowledge) {
    await uploadKnowledge(server, assistantID, found.knowledge);
  }
  console.log(`${found.key}: ${done} ${assistantID}, model ${String(body.model ?? "catalogue default")}`);
}
console.log(`Allowed origins: ${allowedOrigins.join(", ")}`);
server.close();
