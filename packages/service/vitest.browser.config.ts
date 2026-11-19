import { request as httpRequest } from "node:http";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "same-origin-service",
      configureServer: (server) => {
        server.middlewares.use((request, response, next) => {
          const target = process.env.WISP_FORWARDER_URL;
          if (target === undefined || !request.url?.startsWith("/v1/")) {
            next();
            return;
          }
          const upstream = httpRequest(`${target}${request.url}`, { method: request.method, headers: request.headers }, (answer) => {
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          });
          upstream.on("error", () => response.destroy());
          request.pipe(upstream);
        });
      },
    },
  ],
  test: {
    include: ["tests/browser/**/*.test.ts"],
    globalSetup: ["tests/browser/globalSetup.ts"],
    testTimeout: 60000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
