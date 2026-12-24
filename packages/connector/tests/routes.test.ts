import { generateKeyPairSync, verify } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readStaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import { afterEach, beforeEach, expect, it } from "vitest";
import { f8Business } from "../demo/f8.js";
import { createEngine } from "../node/engine.js";
import { createConnector } from "../node/routes.js";
import { staffHeader } from "../src/connectorRoutes.js";

const pair = generateKeyPairSync("ed25519", { publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const signing = { keyID: "0f8fad5b-d9cb-469f-a165-70867728950e", assistantID: "7c9e6679-7425-40de-944b-e07fc1f90ae7", privateKey: pair.privateKey };
let server: Server;
let origin: string;

beforeEach(async () => {
  server = createServer((request, response) => void handle(request, response, String(request.url).slice(1)));
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const handle = createConnector({ business: f8Business, engine: createEngine(f8Business, undefined, () => undefined), siteOrigin: origin, secret: "secret", serviceURL: "http://service.example", signing });
});

afterEach(() => new Promise((resolve) => server.close(resolve)));

async function call(method: string, path: string, headers: Record<string, string> = {}, body?: object) {
  const answer = await fetch(`${origin}/${path}`, { method, headers: { origin, [staffHeader]: "1", ...headers }, body: body && JSON.stringify(body) });
  return { status: answer.status, cookie: answer.headers.get("set-cookie") ?? "", body: (await answer.json()) as Record<string, unknown> };
}

async function signIn(staffID = "maud"): Promise<Record<string, string>> {
  const { cookie } = await call("POST", "signin", {}, { staffID });
  expect(cookie).toMatch(/HttpOnly; SameSite=Strict/);
  return { cookie: cookie.split(";")[0] ?? "" };
}

it("signs a pass for the person who is signed in, and for nobody else", async () => {
  const { body } = await call("POST", "session", await signIn(), {});
  const read = readStaffPass(String(body.pass));
  expect(read?.pass).toMatchObject({ endUserID: "staff-maud", assistantID: signing.assistantID, keyID: signing.keyID });
  expect(read && verify(null, read.message, pair.publicKey, Buffer.from(read.signature, "base64url"))).toBe(true);
  const strangers: Record<string, string>[] = [{}, { cookie: "wispStaff-f8=maud.wrong" }, { cookie: "wispStaff-f8=maud" }];
  for (const headers of strangers) {
    expect((await call("POST", "session", headers, {})).status).toBe(401);
  }
});

it("refuses a change from another site, without the staff header or without the right", async () => {
  const maud = await signIn();
  const change = { tool: "proposePriceChange", arguments: { productID: "norr-50-f12", price: 1 } };
  expect((await call("POST", "proposals", { ...maud, origin: "https://elsewhere.example" }, change)).status).toBe(403);
  expect((await call("POST", "proposals", { ...maud, [staffHeader]: "" }, change)).status).toBe(403);
  expect(await call("POST", "proposals", await signIn("idriss"), change)).toMatchObject({ status: 422, body: { error: expect.stringContaining("Ask Maud Kervella") } });
  expect((await call("POST", "proposals", maud, change)).status).toBe(200);
  expect((await call("POST", "proposals", maud, { tool: "toString", arguments: {} })).status).toBe(422);
  expect((await call("POST", "proposals", maud, { nothing: true })).status).toBe(400);
});

it("serves the public routes to the site only, and slows down a flood", async () => {
  const read = (headers: Record<string, string> = {}) => call("POST", "public/tools/readStock", headers, { arguments: { search: "norr" } });
  expect((await read()).body).toMatchObject({ products: [{ availability: "Out of stock" }] });
  expect((await read({ origin: "https://elsewhere.example" })).status).toBe(403);
  const flood = await Promise.all(Array.from({ length: 40 }, () => read()));
  expect(flood.some((answer) => answer.status === 429)).toBe(true);
});
