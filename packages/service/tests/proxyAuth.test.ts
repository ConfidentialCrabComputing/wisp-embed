import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createProxyAuth, ProxyAuthError } from "../src/proxyAuth.js";

type Answer = { status: number; body: unknown };

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

async function tokenEndpoint(answers: Answer[]): Promise<{ issuer: string; presented: string[] }> {
  const presented: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      presented.push(new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("refresh_token") ?? "");
      const answer = answers[Math.min(presented.length - 1, answers.length - 1)] ?? { status: 500, body: {} };
      response.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close = () => new Promise((resolve) => server.close(() => resolve()));
  return { issuer: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, presented };
}

describe("createProxyAuth", () => {
  it("keeps the rotated refresh token but refuses an identity token that is unreadable or already expired", async () => {
    const withoutExpiry = `e30.${Buffer.from(JSON.stringify({ sub: "x" })).toString("base64url")}.sig`;
    const endpoint = await tokenEndpoint([
      { status: 200, body: { id_token: "not-a-jwt", refresh_token: "second" } },
      { status: 200, body: { id_token: withoutExpiry, refresh_token: "third" } },
    ]);
    const auth = createProxyAuth({ issuer: endpoint.issuer, clientID: "c", refreshToken: "first" });
    await expect(auth.bearer()).rejects.toThrow("already expired");
    await expect(auth.bearer()).rejects.toThrow("already expired");
    await expect(auth.bearer()).rejects.toThrow("already expired");
    expect(endpoint.presented).toEqual(["first", "second", "third"]);
  });

  it("retries after a server error, a malformed answer or another client error, but never after invalid_grant", async () => {
    const endpoint = await tokenEndpoint([
      { status: 503, body: {} },
      { status: 200, body: { refresh_token: "missing identity token" } },
      { status: 401, body: { error: "invalid_client" } },
      { status: 400, body: { error: "invalid_grant" } },
    ]);
    const auth = createProxyAuth({ issuer: endpoint.issuer, clientID: "c", refreshToken: "first" });
    await expect(auth.bearer()).rejects.toThrow(ProxyAuthError);
    await expect(auth.bearer()).rejects.toThrow("did not issue tokens");
    await expect(auth.bearer()).rejects.toThrow("did not issue tokens");
    await expect(auth.bearer()).rejects.toThrow("was refused");
    await expect(auth.bearer()).rejects.toThrow("was refused");
    expect(endpoint.presented).toHaveLength(4);
  });

  it("reports an unreachable token endpoint", async () => {
    const auth = createProxyAuth({ issuer: "http://127.0.0.1:1", clientID: "c", refreshToken: "first" });
    await expect(auth.bearer()).rejects.toThrow("unreachable");
  });
});
