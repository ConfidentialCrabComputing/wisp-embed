import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestProject } from "vitest/node";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };
import { pinsDocument, signedPins } from "../helpers/attestation.js";

declare module "vitest" {
  export interface ProvidedContext {
    pinsOrigin: string;
    pccsOrigin: string;
  }
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const pins = await signedPins(pinsDocument([recorded.measurements]));
  const pinsServer = createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }).end(pins);
  });
  const pccsServer = createServer((request, response) => {
    const hit = recorded.responses.find((entry) => entry.url.endsWith((request.url ?? "").replace(/^\/tdx\/certification\/v4/, "")));
    if (!hit) {
      response.writeHead(404, { "access-control-allow-origin": "*" }).end();
      return;
    }
    response.writeHead(hit.status, hit.headers).end(hit.body);
  });
  project.provide("pinsOrigin", await listen(pinsServer));
  project.provide("pccsOrigin", await listen(pccsServer));
  return async () => {
    pinsServer.closeAllConnections();
    pccsServer.closeAllConnections();
    pinsServer.close();
    pccsServer.close();
  };
}
