/*
 * Serves the demo site on this machine against a deployed Embed service, with
 * attestation verification on. It plays the pages' backend: it reads the
 * Organization's API key from a file and mints Session Tokens. It changes no
 * Assistant (that is provisionCases.ts) and never prints the key.
 *
 *   tsx scripts/dev.ts <file with {"serviceURL", "apiKey"}>
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import { createServer } from "vite";
import { caseAssistants } from "./caseAssistants.js";
import { demoBackend, findAssistants } from "./demoBackend.js";

const sitePort = 5174;
const saved = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as { serviceURL: string; apiKey: string };
const server = createServerClient({ serviceURL: saved.serviceURL, apiKey: saved.apiKey });

const assistants = await findAssistants(server);
for (const found of caseAssistants.filter((candidate) => !assistants[candidate.key])) {
  console.log(`No Assistant "${found.name}" in the Organization: the case "${found.key}" is hidden. Run provision first.`);
}

const site = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "warn",
  plugins: [react(), demoBackend(server, { serviceURL: saved.serviceURL, assistants })],
  server: { host: "localhost", port: sitePort, strictPort: true },
});
await site.listen();
console.log(`Cases: ${Object.keys(assistants).join(", ")} on ${saved.serviceURL}.`);
console.log(`Open http://localhost:${sitePort}   (Ctrl-C stops)`);

process.once("SIGINT", () => {
  server.close();
  void site.close().then(() => process.exit(0));
});
