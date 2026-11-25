import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";

export interface ProxySignIn {
  refreshToken: string;
  userID: string;
}

const callbackPorts = [49873, 49874, 49875, 49876, 49877];
const signInTimeoutMs = 5 * 60 * 1000;

function listenOnFreePort(server: Server): Promise<number> {
  return callbackPorts.reduce<Promise<number>>(
    (previous, port) =>
      previous.catch(
        () =>
          new Promise<number>((resolve, reject) => {
            server.once("error", reject);
            server.listen(port, "127.0.0.1", () => {
              server.off("error", reject);
              resolve(port);
            });
          }),
      ),
    Promise.reject(new Error("start")),
  );
}

async function exchange(
  issuer: string,
  clientID: string,
  redirectURI: string,
  code: string,
  verifier: string,
): Promise<ProxySignIn> {
  const response = await fetch(`${issuer}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectURI,
      client_id: clientID,
      code_verifier: verifier,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    refresh_token?: unknown;
    id_token?: unknown;
    error?: unknown;
  };
  if (
    !response.ok ||
    typeof body.refresh_token !== "string" ||
    typeof body.id_token !== "string"
  ) {
    throw new Error(
      `The token exchange failed with HTTP ${response.status} ${String(body.error ?? "")}`,
    );
  }
  const [, payload = ""] = body.id_token.split(".");
  const claims = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as { sub?: unknown };
  return { refreshToken: body.refresh_token, userID: String(claims.sub) };
}

/*
 * Signs the Wisp user in with OAuth authorization code and PKCE on a
 * loopback callback: the first free registered port takes the redirect, the
 * browser opens the authorize page, and the code is exchanged for a refresh
 * token that only the caller's memory keeps. Gives up after five minutes.
 */
export async function signInToProxy(
  issuer: string,
  clientID: string,
  log: (line: string) => void,
): Promise<ProxySignIn> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");
  let redirectURI = "";
  let settle: (outcome: ProxySignIn | Error) => void = () => undefined;
  const settled = new Promise<ProxySignIn | Error>((resolve) => {
    settle = resolve;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", redirectURI);
    if (url.pathname !== "/callback") {
      response.writeHead(404).end();
      return;
    }
    const code = url.searchParams.get("code");
    if (url.searchParams.get("state") !== state || !code) {
      response.writeHead(400).end("Sign-in failed. Return to the terminal.");
      settle(
        new Error(
          `The sign-in failed: ${url.searchParams.get("error") ?? "state mismatch or no code"}`,
        ),
      );
      return;
    }
    exchange(issuer, clientID, redirectURI, code, verifier)
      .then((signedIn) => {
        response
          .writeHead(200, { "content-type": "text/html" })
          .end(
            "<p>Signed in to Wisp. You can close this tab and return to the demo.</p>",
          );
        settle(signedIn);
      })
      .catch((error: unknown) => {
        response
          .writeHead(500)
          .end("Token exchange failed. Return to the terminal.");
        settle(new Error(String(error)));
      });
  });
  const port = await listenOnFreePort(server).catch(() => {
    throw new Error(
      `No sign-in callback port is free (${callbackPorts.join(", ")})`,
    );
  });
  redirectURI = `http://127.0.0.1:${port}/callback`;
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientID,
    redirect_uri: redirectURI,
    scope: "openid profile email offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  const authorizeURL = `${issuer}/oauth/authorize?${query.toString()}`;
  log(
    `Sign in to Wisp in the browser tab that opened (or open ${authorizeURL}).`,
  );
  execFile("open", [authorizeURL]);
  const timer = setTimeout(
    () => settle(new Error("Nobody signed in within five minutes")),
    signInTimeoutMs,
  );
  const outcome = await settled;
  clearTimeout(timer);
  server.close();
  server.closeAllConnections();
  if (outcome instanceof Error) {
    throw outcome;
  }
  return outcome;
}
