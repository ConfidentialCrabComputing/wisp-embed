/*
 * Runs the robot page on this machine against a deployed Embed service, with
 * attestation verification on. It plays the page's backend: it reads the
 * Organization's API key from a file, creates or updates the robot's
 * Assistant, and mints Session Tokens for the page. It never prints the key.
 *
 *   tsx scripts/robotDev.ts <file with {"serviceURL", "apiKey"}>
 *   ROBOT_MODEL=<model id of the catalogue> picks a model other than the default.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createServerClient } from "@wisp-embed/server/serverClient";
import { createServer } from "vite";
import { sessionTokenRoute } from "../src/demoUser.js";
import { robotAssistantName, robotPrompt, robotToolDefinitions } from "../src/robot/robotTools.js";

const sitePort = 5174;
const siteOrigin = `http://localhost:${sitePort}`;
const saved = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as { serviceURL: string; apiKey: string };
const server = createServerClient({ serviceURL: saved.serviceURL, apiKey: saved.apiKey });

async function send<T>(method: string, path: string, expected: number, body?: unknown): Promise<T> {
  const answer = await server.request({ method, path, body });
  if (!(answer instanceof Response)) {
    throw new Error(`${method} ${path} failed: ${answer.failure}`);
  }
  if (answer.status !== expected) {
    throw new Error(`${method} ${path} answered HTTP ${answer.status}: ${await answer.text()}`);
  }
  return (await answer.json()) as T;
}

const document = {
  name: robotAssistantName,
  prompt: { template: robotPrompt, variables: [] },
  model: process.env.ROBOT_MODEL,
  limits: { tokensPerEndUserPerDay: 2_000_000, concurrentTurnsPerEndUser: 2 },
  retentionMinutes: 60,
  allowedOrigins: [siteOrigin],
  dictation: true,
  clientTools: robotToolDefinitions,
};

const { assistants } = await send<{ assistants: { assistantID: string; name: string }[] }>("GET", "/v1/assistants", 200);
let assistantID = assistants.find((assistant) => assistant.name === robotAssistantName)?.assistantID;
if (assistantID) {
  await send("PUT", `/v1/assistants/${assistantID}`, 200, document);
} else {
  assistantID = (await send<{ assistantID: string }>("POST", "/v1/assistants", 201, document)).assistantID;
}
const robotAssistantID = assistantID;

process.env.VITE_WISP_SERVICE_URL = saved.serviceURL;
process.env.VITE_ROBOT_ASSISTANT_ID = robotAssistantID;
const site = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "warn",
  plugins: [
    react(),
    {
      name: "robot-session-token",
      configureServer(devServer) {
        devServer.middlewares.use(sessionTokenRoute, (request, response) => {
          if (request.method !== "POST") {
            response.statusCode = 405;
            response.end();
            return;
          }
          server
            .mintSessionToken({ assistantID: robotAssistantID, endUserID: "robot-demo-visitor" })
            .then((token) => {
              response.setHeader("content-type", "application/json");
              response.setHeader("cache-control", "no-store");
              response.end(JSON.stringify(token));
            })
            .catch((error: unknown) => {
              process.stderr.write(`Minting a Session Token failed: ${String(error)}\n`);
              response.statusCode = 502;
              response.end();
            });
        });
      },
    },
  ],
  server: { host: "localhost", port: sitePort, strictPort: true },
});
await site.listen();
console.log(`Robot Assistant ${robotAssistantID} is ready on ${saved.serviceURL}.`);
console.log(`Open ${siteOrigin}/robot.html   (Ctrl-C stops)`);

process.once("SIGINT", () => {
  server.close();
  void site.close().then(() => process.exit(0));
});
