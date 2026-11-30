/*
 * The pages' backend as a Vercel function: buildSite.ts bundles this file.
 * The Organization's API key comes from the environment and never reaches a page.
 *
 *   EMBED_SERVICE_URL   the Embed service, such as https://api.embed.usewisp.io
 *   EMBED_API_KEY       an API key of the Organization that holds the cases' Assistants
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import { answerBackend, findAssistants } from "./demoBackend.js";

type Answer = (request: IncomingMessage, response: ServerResponse) => boolean;

async function start(): Promise<Answer> {
  const serviceURL = process.env.EMBED_SERVICE_URL;
  const apiKey = process.env.EMBED_API_KEY;
  if (!serviceURL || !apiKey) {
    throw new Error("EMBED_SERVICE_URL and EMBED_API_KEY must be set");
  }
  const server = createServerClient({ serviceURL, apiKey });
  const config = { serviceURL, assistants: await findAssistants(server) };
  return (request, response) => answerBackend(request, response, server, config);
}

// One attested channel and one Assistant lookup per warm instance; a failed start is tried again on the next request.
let ready: Promise<Answer> | undefined;

export default function handle(request: IncomingMessage, response: ServerResponse): void {
  ready ??= start();
  ready
    .then((answer) => {
      if (!answer(request, response)) {
        response.statusCode = 404;
        response.end();
      }
    })
    .catch((error: unknown) => {
      ready = undefined;
      process.stderr.write(`The demo backend did not start: ${String(error)}\n`);
      response.statusCode = 502;
      response.end();
    });
}
