import { createServer, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { TestProject } from "vitest/node";
import { defaultChannelLimits } from "../../src/channelRoutes.js";
import { createTestOrganization, publicDocument, testDocument, newClerkOrganizationID } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import { serviceConfig, startTestService } from "../helpers/stack.js";
import { markers } from "./markers.js";

export interface WireExchange {
  method: string;
  path: string;
  requestHeaders: IncomingHttpHeaders;
  requestBody: string;
  status: number;
  responseHeaders: IncomingHttpHeaders;
  responseBody: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    backendURL: string;
    busyServiceURL: string;
  }
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function recordingForwarder(target: string, exchanges: WireExchange[]): Server {
  return createServer(async (request, response) => {
    const requestBody = await readBody(request);
    const upstream = httpRequest(`${target}${request.url ?? ""}`, { method: request.method, headers: { ...request.headers, host: new URL(target).host } }, (answer) => {
      const chunks: Buffer[] = [];
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        response.write(chunk);
      });
      answer.on("end", () => {
        const exchange = { method: request.method ?? "", path: request.url ?? "", requestHeaders: request.headers, requestBody: requestBody.toString("latin1") };
        exchanges.push({ ...exchange, status: answer.statusCode ?? 0, responseHeaders: answer.headers, responseBody: Buffer.concat(chunks).toString("latin1") });
        response.end();
      });
    });
    upstream.on("error", () => response.destroy());
    response.on("close", () => upstream.destroy());
    upstream.end(requestBody);
  });
}

function backendServer(handle: (path: string, body: Record<string, string>) => Promise<unknown>): Server {
  return createServer(async (request, response) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
    if (request.method === "OPTIONS") {
      response.writeHead(204, cors).end();
      return;
    }
    try {
      const answer = await handle(request.url ?? "", JSON.parse((await readBody(request)).toString("utf8")) as Record<string, string>);
      response.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify(answer));
    } catch (error) {
      response.writeHead(500, cors).end(String(error));
    }
  });
}

/*
 * Starts what a browser page talks to, once for every project of the run:
 * the service behind a forwarder that records every outer exchange (also
 * reached from the page's own origin through the config's middleware), a
 * stand-in for the Organization's backend that creates the Assistant and
 * mints Session Tokens through the server package, over that same forwarder,
 * a second forwarder with its own record for the browserKey Assistant, so its
 * test checks its own exchanges while the others count theirs, and a second
 * service whose handshake bucket holds a single token.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const running = process.env.WISP_BACKEND_URL;
  const runningBusy = process.env.WISP_BUSY_SERVICE_URL;
  if (running !== undefined && runningBusy !== undefined) {
    project.provide("backendURL", running);
    project.provide("busyServiceURL", runningBusy);
    return async () => undefined;
  }
  const fake = await startFakeProxy();
  fake.set({ deltas: [markers.reply] });
  const service = await startTestService(serviceConfig(fake));
  const busyService = await startTestService(serviceConfig(fake, { channelLimits: { ...defaultChannelLimits, handshakesPerSecond: 0.0001, handshakeBurst: 1 } }));
  const stallingFake = await startFakeProxy();
  stallingFake.set({ scenario: "stall", deltas: [markers.partial] });
  const stallingService = await startTestService(serviceConfig(stallingFake, { stallTimeoutMs: 30_000, turnMaxMs: 30_000 }));
  const stallingServer = createServerClient({ serviceURL: stallingService.url, apiKey: (await createTestOrganization(stallingService.url, "Stalling", newClerkOrganizationID())).apiKey.key, verification: "off" });
  const exchanges: WireExchange[] = [];
  const forwarder = recordingForwarder(service.url, exchanges);
  const serviceURL = `http://localhost:${await listen(forwarder)}`;
  process.env.WISP_FORWARDER_URL = serviceURL;
  const apiKey = (await createTestOrganization(service.url, "Browser", newClerkOrganizationID())).apiKey.key;
  const server = createServerClient({ serviceURL, apiKey, verification: "off" });
  const keyBoundExchanges: WireExchange[] = [];
  const keyBoundForwarder = recordingForwarder(service.url, keyBoundExchanges);
  const keyBoundURL = `http://localhost:${await listen(keyBoundForwarder)}`;
  const keyBoundServer = createServerClient({ serviceURL: keyBoundURL, apiKey, verification: "off" });
  const backend = backendServer(async (path, body) => {
    if (path === "/setup") {
      const prompt = { template: `${markers.prompt} for the {{plan}} plan.`, variables: ["plan"] };
      const created = await server.request({ method: "POST", path: "/v1/assistants", body: testDocument({ allowedOrigins: [body.origin], prompt }) });
      if (!(created instanceof Response) || created.status !== 201) {
        throw new Error("Creating the Assistant failed");
      }
      return { serviceURL, assistantID: ((await created.json()) as { assistantID: string }).assistantID };
    }
    if (path === "/setupPublic") {
      const created = await server.request({ method: "POST", path: "/v1/assistants", body: publicDocument({ allowedOrigins: [body.origin], prompt: { template: markers.prompt, variables: [] } }) });
      if (!(created instanceof Response) || created.status !== 201) {
        throw new Error("Creating the Assistant failed");
      }
      return { serviceURL, assistantID: ((await created.json()) as { assistantID: string }).assistantID };
    }
    if (path === "/setupKeyBound") {
      const prompt = { template: `${markers.prompt} for the {{plan}} plan.`, variables: ["plan"] };
      const created = await keyBoundServer.request({ method: "POST", path: "/v1/assistants", body: testDocument({ access: "browserKey", allowedOrigins: [body.origin], prompt }) });
      if (!(created instanceof Response) || created.status !== 201) {
        throw new Error("Creating the Assistant failed");
      }
      return { serviceURL: keyBoundURL, assistantID: ((await created.json()) as { assistantID: string }).assistantID };
    }
    if (path === "/keyBoundToken") {
      return keyBoundServer.mintSessionToken({ assistantID: body.assistantID ?? "", endUserID: body.endUserID ?? markers.endUser, promptVariables: { plan: markers.variable } });
    }
    if (path === "/keyBoundRecorded") {
      return { exchanges: keyBoundExchanges, secrets: [apiKey] };
    }
    if (path === "/setupCancelling") {
      const created = await stallingServer.request({ method: "POST", path: "/v1/assistants", body: testDocument({ allowedOrigins: [body.origin], cancelOnDisconnect: true }) });
      if (!(created instanceof Response) || created.status !== 201) {
        throw new Error("Creating the Assistant failed");
      }
      return { serviceURL: stallingService.url, assistantID: ((await created.json()) as { assistantID: string }).assistantID };
    }
    if (path === "/stallingToken") {
      return stallingServer.mintSessionToken({ assistantID: body.assistantID ?? "", endUserID: markers.endUser });
    }
    if (path === "/token") {
      return server.mintSessionToken({ assistantID: body.assistantID ?? "", endUserID: body.endUserID ?? markers.endUser, promptVariables: { plan: markers.variable } });
    }
    return { exchanges, secrets: [apiKey] };
  });
  const backendURL = `http://localhost:${await listen(backend)}`;
  process.env.WISP_BACKEND_URL = backendURL;
  process.env.WISP_BUSY_SERVICE_URL = busyService.url;
  project.provide("backendURL", backendURL);
  project.provide("busyServiceURL", busyService.url);
  return async () => {
    server.close();
    keyBoundServer.close();
    stallingServer.close();
    backend.closeAllConnections();
    forwarder.closeAllConnections();
    keyBoundForwarder.closeAllConnections();
    backend.close();
    forwarder.close();
    keyBoundForwarder.close();
    await service.close();
    await busyService.close();
    await stallingService.close();
    await fake.close();
    await stallingFake.close();
  };
}
