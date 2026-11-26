/*
 * The backend of the demo pages, as a Vite middleware. It holds the API key
 * (inside `server`) and does two things: tells a page where the service is
 * and which Assistant each case uses, and mints Session Tokens per case.
 */
import type { ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { ServerClient } from "@wisp-embed/server/serverClient";
import { configRoute, sessionTokenRoute } from "../src/demoConfig.js";
import type { DemoConfig } from "../src/demoConfig.js";
import { caseAssistants } from "./caseAssistants.js";

function json(response: ServerResponse, body: unknown): void {
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
}

export function demoBackend(server: ServerClient, config: DemoConfig): Plugin {
  return {
    name: "wisp-demo-backend",
    configureServer(devServer) {
      devServer.middlewares.use(configRoute, (_request, response) => json(response, config));
      devServer.middlewares.use(sessionTokenRoute, (request, response) => {
        const query = new URL(request.url ?? "/", "http://demo").searchParams;
        const key = query.get("case");
        const found = caseAssistants.find((candidate) => candidate.key === key);
        const assistantID = config.assistants[key ?? ""];
        if (request.method !== "POST" || !found || !assistantID) {
          response.statusCode = 400;
          response.end();
          return;
        }
        // ponytail: one End User per case, so every visitor shares its history and limits. Fine on localhost; a public host needs an id per visitor.
        // A case with several people (HR) names the one the page is signed in as; a real backend takes it from its own session.
        const endUser = found.people?.()[query.get("as") ?? ""] ?? found.endUser;
        server
          .mintSessionToken({ assistantID, ...endUser })
          .then((token) => json(response, token))
          .catch((error: unknown) => {
            process.stderr.write(`Minting a Session Token failed: ${String(error)}\n`);
            response.statusCode = 502;
            response.end();
          });
      });
    },
  };
}
