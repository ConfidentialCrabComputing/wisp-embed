import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWTPayload } from "jose";

export const memberIssuer = "https://clerk.console.example";
export const memberAudience = "wisp-embed-console";
export const consoleOrigin = "https://console.example";
export const memberKeyID = "member-test-key";

export interface MemberIssuer {
  jwksURL: string;
  jwksRequests: () => number;
  setMode: (mode: JWKSMode) => void;
  sign: (claims?: JWTPayload, options?: SignOptions) => Promise<string>;
  close: () => Promise<void>;
}

export type JWKSMode = "keys" | "drop" | "error";

export interface SignOptions {
  issuer?: string;
  audience?: string;
  subject?: string;
  expiresIn?: string | null;
  foreignKey?: boolean;
  issuedAt?: number | null;
}

export function memberAuthConfig(jwksURL: string) {
  return {
    issuer: memberIssuer,
    jwksURL,
    audience: memberAudience,
    origins: new Set([consoleOrigin]),
  };
}

export async function startMemberIssuer(defaultClerkOrganizationID = "org_Linked"): Promise<MemberIssuer> {
  const keys = await generateKeyPair("RS256");
  const foreign = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(keys.publicKey)),
    kid: memberKeyID,
    alg: "RS256",
    use: "sig",
  };
  let mode: JWKSMode = "keys";
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    if (mode === "drop") {
      response.destroy();
      return;
    }
    if (mode === "error") {
      response.writeHead(502);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The JWKS server did not listen");
  }
  return {
    jwksURL: `http://127.0.0.1:${address.port}/.well-known/jwks.json`,
    jwksRequests: () => requests,
    setMode: (value) => {
      mode = value;
    },
    sign: (claims = {}, options = {}) => {
      let builder = new SignJWT({
        o: { id: defaultClerkOrganizationID },
        azp: consoleOrigin,
        ...claims,
      })
        .setProtectedHeader({ alg: "RS256", kid: memberKeyID })
        .setIssuer(options.issuer ?? memberIssuer)
        .setAudience(options.audience ?? memberAudience)
        .setSubject(options.subject ?? "user_member");
      if (options.issuedAt !== null) {
        builder = builder.setIssuedAt(options.issuedAt);
      }
      if (options.expiresIn !== null) {
        builder = builder.setExpirationTime(options.expiresIn ?? "5m");
      }
      let key = keys.privateKey;
      if (options.foreignKey) {
        key = foreign.privateKey;
      }
      return builder.sign(key);
    },
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        }),
      ),
  };
}
