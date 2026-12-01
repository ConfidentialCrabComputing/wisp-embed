/*
 * The backend of the demo pages: one request handler, used as a Vite
 * middleware on a laptop and as a function on Vercel. It holds the API key
 * (inside `server`) and does two things: tells a page where the service is
 * and which Assistant each case uses, and mints Session Tokens per case.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import { configRoute, sessionTokenRoute } from "../src/demoConfig.js";
import type { DemoConfig } from "../src/demoConfig.js";
import { caseAssistants } from "./caseAssistants.js";

const visitorCookie = "wisp-demo-visitor";

function json(response: ServerResponse, body: unknown): void {
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
}

function refuse(response: ServerResponse, status: number): void {
  response.statusCode = status;
  response.end();
}

/* The Assistant of each case, found in the Organization by name. A case without one is left out. */
export async function findAssistants(server: ServerClient): Promise<Record<string, string>> {
  const answer = await server.request({ method: "GET", path: "/v1/assistants" });
  if (!(answer instanceof Response)) {
    throw new Error(`Listing the Assistants failed: ${answer.failure}`);
  }
  if (answer.status !== 200) {
    throw new Error(`Listing the Assistants answered HTTP ${answer.status}`);
  }
  const listed = (await answer.json()) as { assistants: { assistantID: string; document: { name: string } }[] };
  const assistants: Record<string, string> = {};
  for (const found of caseAssistants) {
    const assistantID = listed.assistants.find((assistant) => assistant.document.name === found.name)?.assistantID;
    if (assistantID) {
      assistants[found.key] = assistantID;
    }
  }
  return assistants;
}

/*
 * Each browser is an End User of its own, so visitors do not share a history or a daily limit.
 * The id lives in a cookie the page's scripts cannot read.
 * ponytail: clearing the cookie gives a fresh End User and a fresh limit; cap the Organization's spend if the site gets abused.
 */
function visitorOf(request: IncomingMessage, response: ServerResponse): string {
  const known = new RegExp(`(?:^|; )${visitorCookie}=([0-9a-f-]{36})(?:;|$)`).exec(request.headers.cookie ?? "")?.[1];
  if (known) {
    return known;
  }
  const visitor = randomUUID();
  let cookie = `${visitorCookie}=${visitor}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`;
  if (request.headers["x-forwarded-proto"] === "https") {
    cookie += "; Secure";
  }
  response.setHeader("set-cookie", cookie);
  return visitor;
}

/* Answers the two routes of the pages' backend; returns false for any other path. */
export function answerBackend(request: IncomingMessage, response: ServerResponse, server: ServerClient, config: DemoConfig): boolean {
  const url = new URL(request.url ?? "/", "http://demo");
  if (url.pathname === configRoute) {
    json(response, config);
    return true;
  }
  if (url.pathname !== sessionTokenRoute) {
    return false;
  }
  const key = url.searchParams.get("case");
  const found = caseAssistants.find((candidate) => candidate.key === key);
  const assistantID = config.assistants[key ?? ""];
  if (request.method !== "POST" || !found || !assistantID) {
    refuse(response, 400);
    return true;
  }
  // A case with several people (HR) names the one the page is signed in as; a real backend takes it from its own session.
  const endUser = found.people?.()[url.searchParams.get("as") ?? ""] ?? found.endUser;
  server
    .mintSessionToken({ assistantID, ...endUser, endUserID: `${endUser.endUserID}-${visitorOf(request, response)}` })
    .then((token) => json(response, token))
    .catch((error: unknown) => {
      process.stderr.write(`Minting a Session Token failed: ${String(error)}\n`);
      refuse(response, 502);
    });
  return true;
}

export function demoBackend(server: ServerClient, config: DemoConfig): Plugin {
  return {
    name: "wisp-demo-backend",
    configureServer(devServer) {
      devServer.middlewares.use((request, response, next) => {
        if (!answerBackend(request, response, server, config)) {
          next();
        }
      });
    },
  };
}
