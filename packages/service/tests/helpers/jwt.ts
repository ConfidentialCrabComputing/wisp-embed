import { createSign, createVerify, generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function signJWT(claims: Record<string, unknown>): string {
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

export function verifyJWT(token: string, expected: { issuer: string; audience: string }): boolean {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) {
    return false;
  }
  if (!createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature, "base64url"))) {
    return false;
  }
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  const audience = [claims.aud].flat();
  return claims.iss === expected.issuer && audience.includes(expected.audience) && typeof claims.exp === "number" && claims.exp > Date.now() / 1000 && typeof claims.sub === "string" && claims.sub.length > 0;
}
