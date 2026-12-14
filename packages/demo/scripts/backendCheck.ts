/* Self-check of the pages' backend with a fake service: tsx scripts/backendCheck.ts */
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MintOptions, ServerClient } from "@usewisp/embed-server/serverClient";
import { answerBackend } from "./demoBackend.js";

const minted: MintOptions[] = [];
const server = {
  mintSessionToken: async (options: MintOptions) => {
    minted.push(options);
    return { token: "t" };
  },
} as unknown as ServerClient;
const config = { serviceURL: "https://service.example", assistants: { clinic: "assistant-clinic", hr: "assistant-hr" } };

interface Answered {
  handled: boolean;
  status: number;
  headers: Record<string, string>;
  body: string;
}

async function ask(method: string, url: string, cookie?: string): Promise<Answered> {
  const answered: Answered = { handled: false, status: 200, headers: {}, body: "" };
  const done = new Promise<void>((resolve) => {
    const response = {
      set statusCode(status: number) {
        answered.status = status;
      },
      setHeader: (name: string, value: string) => {
        answered.headers[name] = value;
      },
      end: (body = "") => {
        answered.body = body;
        resolve();
      },
    } as unknown as ServerResponse;
    answered.handled = answerBackend({ method, url, headers: { cookie } } as IncomingMessage, response, server, config);
    if (!answered.handled) {
      resolve();
    }
  });
  await done;
  return answered;
}

assert.equal((await ask("GET", "/clinic.html")).handled, false, "other paths are not the backend's");
assert.deepEqual(JSON.parse((await ask("GET", "/embed/api/config")).body), config);
assert.equal(JSON.stringify(config).includes("apiKey"), false);
assert.equal((await ask("GET", "/api/session-token?case=clinic")).status, 400, "minting needs POST");
assert.equal((await ask("POST", "/api/session-token?case=bank")).status, 400, "an unknown case");
assert.equal((await ask("POST", "/api/session-token?case=robot")).status, 400, "a case without an Assistant");
assert.equal(minted.length, 0);

// A new browser gets an End User of its own, kept in a cookie scripts cannot read
const first = await ask("POST", "/api/session-token?case=clinic");
const cookie = first.headers["set-cookie"] ?? "";
const visitor = /^wisp-demo-visitor=([0-9a-f-]{36}); Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/.exec(cookie)?.[1];
assert.ok(visitor, cookie);
assert.deepEqual(minted[0], { assistantID: "assistant-clinic", endUserID: `juniper-demo-patient-${visitor}` });
assert.equal(first.body, '{"token":"t"}');

// The same browser stays the same End User; a forged cookie is not taken as an id
const again = await ask("POST", "/api/session-token?case=clinic", `theme=dark; wisp-demo-visitor=${visitor}`);
assert.equal(again.headers["set-cookie"], undefined);
assert.equal(minted[1]?.endUserID, minted[0]?.endUserID);
await ask("POST", "/api/session-token?case=clinic", "wisp-demo-visitor=../../admin");
assert.match(minted[2]?.endUserID ?? "", /^juniper-demo-patient-[0-9a-f-]{36}$/);
assert.notEqual(minted[2]?.endUserID, minted[0]?.endUserID);

// HR: the page names the person; each is an End User of their own, with their prompt variables
await ask("POST", "/api/session-token?case=hr&as=tomas", `wisp-demo-visitor=${visitor}`);
assert.equal(minted[3]?.endUserID, `fernhill-demo-tomas-${visitor}`);
assert.equal(minted[3]?.promptVariables?.office, "Lisbon");
await ask("POST", "/api/session-token?case=hr&as=nobody", `wisp-demo-visitor=${visitor}`);
assert.equal(minted[4]?.endUserID, `fernhill-demo-lena-${visitor}`, "an unknown person falls back to the first one");

console.log("demo backend: ok");
