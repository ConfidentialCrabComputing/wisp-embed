import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestProject } from "vitest/node";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };
import { pinsDocument, signedPins } from "../helpers/attestation.js";
import { recordedCollateral } from "../helpers/recordedAttestation.js";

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
    const hit = recordedCollateral(request.url ?? "");
    if (!hit) {
      response.writeHead(404, { "access-control-allow-origin": "*" }).end();
      return;
    }
    const exposed = Object.keys(hit.headers).filter((name) => name !== "content-type").join(", ");
    response.writeHead(hit.status, { ...hit.headers, "access-control-allow-origin": "*", "access-control-expose-headers": exposed }).end(hit.body);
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
