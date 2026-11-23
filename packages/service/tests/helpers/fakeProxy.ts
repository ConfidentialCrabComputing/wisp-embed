import { randomUUID } from "node:crypto";
import { answerTranscription, defaultTranscriber } from "./fakeTranscription.js";
import type { Transcriber, TranscriptionInput } from "./fakeTranscription.js";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { titlePrompt } from "../../src/titles.js";
import { signJWT, verifyJWT } from "./jwt.js";
import { errorMarker, streamFrames, usageFrame } from "./fakeStreams.js";
import type { Frame, Scenario } from "./fakeStreams.js";
import { recordedAttestation } from "./proxyAttestationFixture.js";
import type { ChatRequest } from "./tools.js";

export const clientID = "embed-test-client";

export interface Refusal {
  status: number;
  body: string;
  delayMs?: number;
}

type Scripted = Frame[] | Refusal | undefined;

type Responder = (request: ChatRequest) => Scripted | Promise<Scripted>;

export interface AttestationAnswer {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
  authValid: boolean;
}

export interface FakeProxy {
  url: string;
  requests: RecordedRequest[];
  transcriptions: TranscriptionInput[];
  grants: string[];
  issued: string[];
  disconnects: () => number;
  initialRefreshToken: string;
  set: (options: {
    scenario?: Scenario;
    deltas?: string[];
    identityTokenSeconds?: number;
    tokenHangs?: boolean;
    failingProviders?: string[];
    unreachableProviders?: string[];
    frameDelayMs?: number;
    titleDeltas?: string[];
    titleFailure?: "cutShort" | "slow";
    responder?: Responder;
    attestation?: AttestationAnswer;
    transcriber?: Transcriber;
  }) => void;
  revokeChain: () => void;
  close: () => Promise<void>;
}

function frame(entry: Frame): string {
  let data = JSON.stringify(entry.data);
  if (typeof entry.data === "string") {
    data = entry.data;
  }
  let text = "";
  if (entry.event) {
    text += `event: ${entry.event}\r\n`;
  }
  return `${text}data: ${data}\r\n\r\n`;
}

export function isTitleRequest(body: string): boolean {
  return body.includes(JSON.stringify(titlePrompt).slice(1, -1));
}

/*
 * One port-0 server playing both Clerk's token endpoint and wisp-proxy's chat
 * and attestation routes. The token endpoint rotates refresh tokens and, like
 * Clerk, revokes the whole chain when a used one comes back. The chat route
 * checks the bearer JWT and answers with the current scenario; the
 * attestation route answers the recorded attestation unless told otherwise.
 */
export async function startFakeProxy(): Promise<FakeProxy> {
  const requests: RecordedRequest[] = [];
  const transcriptions: TranscriptionInput[] = [];
  let transcriber: Transcriber = defaultTranscriber;
  const grants: string[] = [];
  const issued: string[] = [];
  const used = new Set<string>();
  const initialRefreshToken = `refresh-${randomUUID()}`;
  let currentRefreshToken: string | null = initialRefreshToken;
  let scenario: Scenario = "reply";
  let deltas = ["Hello", " world"];
  let identityTokenSeconds = 3600;
  let tokenHangs = false;
  let failingProviders: string[] = [];
  let unreachableProviders: string[] = [];
  let frameDelayMs = 0;
  let titleFailure: "cutShort" | "slow" | undefined;
  let titleDeltas: string[] | undefined;
  let responder: Responder | undefined;
  let attestation: AttestationAnswer = { status: 200, body: recordedAttestation.attestation };
  let disconnects = 0;
  let url = "";

  function token(body: string, response: ServerResponse): void {
    if (tokenHangs) {
      return;
    }
    const form = new URLSearchParams(body);
    const presented = form.get("refresh_token") ?? "";
    grants.push(presented);
    if (form.get("grant_type") !== "refresh_token" || form.get("client_id") !== clientID || presented !== currentRefreshToken) {
      if (used.has(presented)) {
        currentRefreshToken = null;
      }
      response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_grant" }));
      return;
    }
    used.add(presented);
    currentRefreshToken = `refresh-${randomUUID()}`;
    issued.push(currentRefreshToken);
    const now = Math.floor(Date.now() / 1000);
    const identityToken = signJWT({ iss: url, aud: [clientID], sub: "user_wispEmbed", iat: now, exp: now + identityTokenSeconds });
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id_token: identityToken, access_token: "opaque", refresh_token: currentRefreshToken, expires_in: identityTokenSeconds }));
  }

  async function chat(recorded: RecordedRequest, response: ServerResponse): Promise<void> {
    if (!recorded.authValid) {
      response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: `bad token ${errorMarker}` }));
      return;
    }
    const [provider = "", mode = "", model = ""] = String((JSON.parse(recorded.body) as { model?: unknown }).model).split(":");
    if (mode !== "fixed") {
      response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "the service must pin a provider" }));
      return;
    }
    if (unreachableProviders.includes(provider)) {
      response.socket?.destroy();
      return;
    }
    if (scenario === "redirect") {
      response.writeHead(307, { location: `${url}/elsewhere` }).end();
      return;
    }
    if (scenario === "badRequest") {
      response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: `bad request ${errorMarker}` }));
      return;
    }
    if (scenario === "unavailable" || failingProviders.includes(provider)) {
      response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: `upstream exploded ${errorMarker}` }));
      return;
    }
    if (scenario === "html") {
      response.writeHead(200, { "content-type": "text/html" }).end(`<p>${errorMarker}</p>`);
      return;
    }
    const title = isTitleRequest(recorded.body);
    const scripted = await responder?.(JSON.parse(recorded.body) as ChatRequest);
    if (!title && scripted && !Array.isArray(scripted)) {
      setTimeout(() => {
        response.writeHead(scripted.status, { "content-type": "application/json" });
        response.end(`event: metadata\ndata: ${JSON.stringify({ resolved_provider: provider, resolved_model: model })}\n\n${scripted.body}`);
      }, scripted.delayMs ?? 0);
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.on("close", () => {
      if (!response.writableFinished) {
        disconnects += 1;
      }
    });
    let frames = streamFrames(scenario, provider, model, deltas);
    let delayMs = frameDelayMs;
    if (title && titleDeltas) {
      frames = streamFrames(scenario, provider, model, titleDeltas);
    }
    if (title && titleFailure === "cutShort") {
      frames = streamFrames("lengthLimited", provider, model, ["Never stored"]);
    }
    if (!title && Array.isArray(scripted)) {
      const reportsUsage = scripted.some((entry) => typeof entry.data === "object" && entry.data !== null && "usage" in entry.data);
      let usageFrames = [usageFrame];
      if (reportsUsage) {
        usageFrames = [];
      }
      frames = [{ event: "metadata", data: { resolved_provider: provider, resolved_model: model } }, ...scripted, ...usageFrames, { data: "[DONE]" }];
    }
    if (title && titleFailure === "slow") {
      frames = streamFrames(scenario, provider, model, Array.from({ length: 30 }, () => "word "));
      delayMs = 100;
    }
    void writeFrames(response, frames, scenario, delayMs);
  }

  async function writeFrames(response: ServerResponse, frames: Frame[], requestScenario: Scenario, delayMs: number): Promise<void> {
    for (const entry of frames) {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      if (response.destroyed) {
        return;
      }
      response.write(frame(entry));
    }
    if (requestScenario === "dropMidStream" || requestScenario === "dropAfterDone") {
      setTimeout(() => response.socket?.destroy(), 50);
      return;
    }
    if (requestScenario !== "stall" && requestScenario !== "holdAfterDone") {
      response.end();
    }
  }

  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (part: Buffer) => chunks.push(part));
    incoming.on("end", () => {
      const raw = Buffer.concat(chunks);
      const body = raw.toString("utf8");
      const authorization = String(incoming.headers["x-wisp-proxy-auth"] ?? "");
      const authValid = authorization.startsWith("Bearer ") && verifyJWT(authorization.slice("Bearer ".length), { issuer: url, audience: clientID });
      const recorded = { method: incoming.method ?? "", path: incoming.url ?? "", headers: incoming.headers, body, authValid };
      requests.push(recorded);
      if (recorded.path === "/oauth/token") {
        token(body, response);
        return;
      }
      if (recorded.path.startsWith("/attestation?")) {
        response.writeHead(attestation.status, { "content-type": "application/json", ...attestation.headers }).end(JSON.stringify(attestation.body ?? {}));
        return;
      }
      if (recorded.path === "/v1/audio/transcriptions") {
        void answerTranscription({ url: `${url}${recorded.path}`, contentType: String(recorded.headers["content-type"] ?? ""), raw, authValid: recorded.authValid }, transcriber, transcriptions, response).catch(() =>
          response.socket?.destroy(),
        );
        return;
      }
      void chat(recorded, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    transcriptions,
    grants,
    issued,
    disconnects: () => disconnects,
    initialRefreshToken,
    set(options) {
      scenario = options.scenario ?? scenario;
      deltas = options.deltas ?? deltas;
      identityTokenSeconds = options.identityTokenSeconds ?? identityTokenSeconds;
      tokenHangs = options.tokenHangs ?? tokenHangs;
      failingProviders = options.failingProviders ?? failingProviders;
      unreachableProviders = options.unreachableProviders ?? unreachableProviders;
      frameDelayMs = options.frameDelayMs ?? frameDelayMs;
      titleFailure = options.titleFailure ?? titleFailure;
      titleDeltas = options.titleDeltas ?? titleDeltas;
      responder = options.responder ?? responder;
      attestation = options.attestation ?? attestation;
      transcriber = options.transcriber ?? transcriber;
    },
    revokeChain() {
      currentRefreshToken = null;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
