import type { Plugin } from "vite";
import type { ServerClient } from "@wisp-embed/server/serverClient";
import { demoUser, sessionTokenRoute } from "../src/demoUser.js";

export function sessionTokenPlugin(server: ServerClient, assistantID: string): Plugin {
  return {
    name: "wisp-demo-session-token",
    configureServer(devServer) {
      devServer.middlewares.use(sessionTokenRoute, (request, response) => {
        if (request.method !== "POST") {
          response.statusCode = 405;
          response.end();
          return;
        }
        const promptVariables = { firstName: demoUser.firstName, workspaceName: demoUser.workspaceName };
        server
          .mintSessionToken({ assistantID, endUserID: demoUser.endUserID, promptVariables })
          .then((token) => {
            response.setHeader("content-type", "application/json");
            response.setHeader("cache-control", "no-store");
            response.end(JSON.stringify(token));
          })
          .catch((error: unknown) => {
            process.stderr.write(`Minting a Session Token failed: ${String(error)}\n`);
            response.statusCode = 502;
            response.end();
          });
      });
    },
  };
}
