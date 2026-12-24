import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { publicInstallationPath, publicInstallationSchema } from "@usewisp/embed-protocol/installation";
import type { PublicInstallation } from "@usewisp/embed-protocol/installation";
import { isInstallationID, isLocalPanelBase, localPanelPorts, panelOriginOf } from "@usewisp/embed-protocol/panelOrigin";
import { createChannel } from "@usewisp/embed-sdk/channel";
import { launcherConfigOf } from "../src/shared/launcherConfig.js";

export interface PanelHostSettings {
  panelBase: string;
  serviceURL: string;
  directory: string;
  consoleOrigins: string[];
  verification?: "off";
}

export interface PanelHost {
  scriptURL: string;
  close: () => Promise<void>;
}

const pinsOrigin = "https://pins.usewisp.io";
const types: Record<string, string> = { ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8" };
const permissions = "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()";

const installationScript = /^\/embed\/v1\/([0-9a-f-]{36})\.js$/;
const ownPagePath = /^\/([0-9a-f-]{36})\/chat$/;

function pagePolicy(serviceURL: string, ancestors: string): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data:",
    `connect-src ${new URL(serviceURL).origin} ${pinsOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${ancestors}`,
  ].join("; ");
}

function answer(response: ServerResponse, status: number, headers: Record<string, string>, body: string | Buffer = ""): void {
  response.writeHead(status, { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", ...headers });
  response.end(body);
}

function unavailable(response: ServerResponse, status: number): void {
  answer(response, status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; frame-ancestors 'none'" }, "Unavailable");
}

function inScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

/*
 * Serves the loader and, on each installation's own origin, the panel page.
 * The page is answered only for a published and active installation read
 * from the service at that moment, and names its one site in
 * frame-ancestors, so no other site can frame it. Nothing about a request is
 * logged.
 */
export async function startPanelHost(settings: PanelHostSettings): Promise<PanelHost> {
  const { panelBase, serviceURL } = settings;
  const loader = await readFile(join(settings.directory, "loader/widget.js"));
  const panelPage = await readFile(join(settings.directory, "panel/panel.html"), "utf8");
  const previewPage = await readFile(join(settings.directory, "panel/preview.html"), "utf8");
  const integrity = `sha384-${createHash("sha384").update(loader).digest("base64")}`;
  const release = createHash("sha256").update(loader).digest("hex").slice(0, 16);
  const channel = createChannel({ serviceURL, verification: settings.verification });

  const installationOf = async (installationID: string): Promise<PublicInstallation | number> => {
    const read = await channel.request({ method: "GET", path: publicInstallationPath(installationID), headers: {} });
    if (!(read instanceof Response)) {
      return 503;
    }
    if (!read.ok) {
      await read.body?.cancel();
      return read.status;
    }
    return publicInstallationSchema.parse(await read.json());
  };

  const serveAsset = async (path: string, response: ServerResponse): Promise<void> => {
    if (!/^\/assets\/[A-Za-z0-9._-]+$/.test(path)) {
      unavailable(response, 404);
      return;
    }
    try {
      const body = await readFile(join(settings.directory, "panel", path));
      answer(response, 200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "public, max-age=31536000, immutable" }, body);
    } catch {
      unavailable(response, 404);
    }
  };

  /*
   * The loader with the closed widget's settings of one installation written
   * around it, so the site makes a single request before anyone opens it. A
   * disabled or unpublished installation gets a loader that shows nothing.
   */
  const serveScript = async (installationID: string, response: ServerResponse): Promise<void> => {
    const installation = await installationOf(installationID);
    let written: object = { installationID, unavailable: true };
    let cache = "no-store";
    if (typeof installation !== "number") {
      written = { installationID, ...launcherConfigOf(installation.presentation) };
      if (!isLocalPanelBase(panelBase)) {
        cache = "public, max-age=60";
      }
    }
    const body = `(function(wispLauncher){${loader.toString("utf8")}\n})(${JSON.stringify(JSON.stringify(written))});`;
    answer(response, 200, { "content-type": types[".js"] ?? "", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cache-control": cache }, body);
  };

  const servePanel = async (installationID: string, origin: string, ownPage: boolean, response: ServerResponse): Promise<void> => {
    if (!isInstallationID(installationID) || panelOriginOf(panelBase, installationID) !== origin) {
      unavailable(response, 404);
      return;
    }
    const installation = await installationOf(installationID);
    if (typeof installation === "number") {
      unavailable(response, installation);
      return;
    }
    if (ownPage && !installation.presentation.ownPage) {
      unavailable(response, 404);
      return;
    }
    let page = panelPage.replace('id="installation">null<', () => `id="installation">${inScript(installation)}<`);
    let ancestors = installation.siteOrigin;
    if (ownPage) {
      page = page.replace("<html ", "<html data-own ");
      ancestors = "'none'";
    }
    answer(response, 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "permissions-policy": permissions, "content-security-policy": pagePolicy(serviceURL, ancestors) }, page);
  };

  const serveBase = (path: string, response: ServerResponse): boolean => {
    const script = { "content-type": types[".js"] ?? "", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
    if (path === "/embed/v1/widget.js") {
      answer(response, 200, { ...script, "cache-control": "public, max-age=300" }, loader);
      return true;
    }
    if (path === `/embed/${release}/widget.js`) {
      answer(response, 200, { ...script, "cache-control": "public, max-age=31536000, immutable" }, loader);
      return true;
    }
    if (path === "/embed/v1/release.json") {
      answer(response, 200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }, JSON.stringify({ release, integrity }));
      return true;
    }
    if (path === "/preview") {
      answer(response, 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; frame-ancestors ${settings.consoleOrigins.join(" ") || "'none'"}` }, previewPage);
      return true;
    }
    return false;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const base = new URL(panelBase);
    const url = new URL(request.url ?? "/", `${base.protocol}//${request.headers.host ?? base.host}`);
    if (request.method !== "GET" && request.method !== "HEAD") {
      unavailable(response, 405);
      return;
    }
    if (url.pathname.startsWith("/assets/")) {
      await serveAsset(url.pathname, response);
      return;
    }
    if (url.origin === base.origin) {
      const [, scriptID] = installationScript.exec(url.pathname) ?? [];
      if (scriptID) {
        await serveScript(scriptID, response);
        return;
      }
      if (!serveBase(url.pathname, response)) {
        unavailable(response, 404);
      }
      return;
    }
    const [, ownID] = ownPagePath.exec(url.pathname) ?? [];
    await servePanel(ownID ?? url.pathname.slice(1), url.origin, ownID !== undefined, response);
  };

  const listen = (port: number, host?: string) =>
    new Promise<Server>((resolve, reject) => {
      const server = createServer((request, response) => {
        handle(request, response).catch(() => unavailable(response, 503));
      });
      server.once("error", reject);
      server.listen(port, host, () => resolve(server));
    });

  const servers: Server[] = [];
  if (isLocalPanelBase(panelBase)) {
    const ports = [Number(new URL(panelBase).port)];
    for (let port = localPanelPorts.first; port <= localPanelPorts.last; port += 1) {
      ports.push(port);
    }
    for (const port of ports) {
      servers.push(await listen(port, "127.0.0.1"), await listen(port, "::1"));
    }
  } else {
    servers.push(await listen(Number(process.env.PORT ?? 8080)));
  }
  return {
    scriptURL: `${panelBase}/embed/v1/widget.js`,
    close: async () => {
      channel.close();
      await Promise.all(
        servers.map((server) => {
          server.closeAllConnections();
          return new Promise((resolve) => server.close(resolve));
        }),
      );
    },
  };
}
