import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export interface PageServer {
  origin: string;
  close: () => Promise<void>;
}

const html = '<!doctype html><meta charset="utf-8"><title>Static site</title><script type="module" src="/page.js"></script>';

export async function bundlePage(): Promise<string> {
  const result = await build({ entryPoints: [fileURLToPath(new URL("./page.ts", import.meta.url))], bundle: true, format: "esm", platform: "browser", target: "es2022", write: false, logLevel: "silent" });
  return result.outputFiles[0]?.text ?? "";
}

export async function servePage(script: string): Promise<PageServer> {
  const server: Server = createServer((request, response) => {
    if (request.url?.startsWith("/page.js")) {
      response.writeHead(200, { "content-type": "text/javascript" }).end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
