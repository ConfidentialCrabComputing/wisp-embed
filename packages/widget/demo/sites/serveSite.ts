import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { escaped } from "./site.js";
import type { DemoPage, DemoSite } from "./site.js";
import { createConnector } from "../../../connector/node/routes.js";
import type { ConnectorSettings } from "../../../connector/node/routes.js";

const folder = fileURLToPath(new URL("./public/", import.meta.url));
const { resolve } = createRequire(import.meta.url);
const types: Record<string, string> = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg", ".woff2": "font/woff2" };

function send(response: ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(body);
}

function fontFolder(name: string): string {
  return dirname(resolve(`@fontsource-variable/${name}/index.css`));
}

async function fontFaces(site: DemoSite): Promise<string[]> {
  const faces = site.fonts.map(async (font) => {
    const [name = "", file = "index.css"] = font.split("/");
    const css = await readFile(join(fontFolder(name), file), "utf8");
    return css.replaceAll("url(./files/", `url(/fonts/${name}/`).replaceAll("font-display: swap", "font-display: optional");
  });
  return Promise.all(faces);
}

/** Asks for the letters of the page before its styles do, so that no text moves when they arrive. */
async function fontLinks(site: DemoSite): Promise<string> {
  const files = (await fontFaces(site)).flatMap((css) => [...css.matchAll(/url\((\/fonts\/[^)]*-latin-[^)]*\.woff2)\)/g)].map(([, file]) => file));
  return files.filter((file) => !file?.includes("-ext-")).map((file) => `<link rel="preload" as="font" type="font/woff2" href="${file}" crossorigin>`).join("");
}

async function styles(site: DemoSite): Promise<string> {
  const sheets = ["base", site.key].map((sheet) => readFile(join(folder, `${sheet}.css`), "utf8"));
  return [...(await fontFaces(site)), ...(await Promise.all(sheets))].join("\n");
}

/* A number never leaves its unit. */
function keepTogether(text: string): string {
  return text.replaceAll(/(\d) (?=(?:mm|cm|km|kg|g|min|h)\b)/g, "$1\u00a0");
}

function forAssistant(site: DemoSite, questions: { en: string[]; fr: string[] } | undefined): string {
  let head = "";
  for (const [language, list] of Object.entries(questions ?? {})) {
    head += `<meta name="wisp-questions" lang="${language}" content="${escaped(JSON.stringify(list))}">`;
  }
  if (site.facts) {
    head += `<script>addEventListener("load", () => globalThis.Wisp?.setContext(${JSON.stringify(site.facts()).replaceAll("<", "\\u003c")}));</script>`;
  }
  return head;
}

async function html(site: DemoSite, path: string, page: DemoPage, snippet: string, questions?: { en: string[]; fr: string[] }): Promise<string> {
  let data = "";
  if (page.data) {
    data = `<script type="application/ld+json">${JSON.stringify(page.data).replaceAll("<", "\\u003c")}</script>`;
  }
  let title = `${page.title} · ${site.name}`;
  if (path === "/") {
    title = `${site.name} · ${page.title}`;
  }
  const header = site.header.replaceAll(`href="${path}"`, `href="${path}" aria-current="page"`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${page.description}">
${await fontLinks(site)}<link rel="stylesheet" href="/site.css">
${data}
${forAssistant(site, questions)}
</head>
<body>
<a class="skip" href="#content">Skip to content</a>
${header}
<main id="content">${keepTogether(page.body)}</main>
${keepTogether(site.footer)}
<script type="module" src="/site.js"></script>
${snippet}
</body>
</html>`;
}

async function officePage(site: DemoSite): Promise<string> {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${site.business.name} · Back office</title>
${await fontLinks(site)}<link rel="stylesheet" href="/office/fonts.css">
<link rel="stylesheet" href="/office/office.css">
</head>
<body>
<div id="office"></div>
<script src="/office/office.js"></script>
</body>
</html>`;
}

export interface SiteSetup {
  snippet: string;
  connector: Omit<ConnectorSettings, "business" | "siteOrigin">;
  officeDirectory: string;
}

/** Serves one example business on one origin: its public site, and its back office under /office. Both read the same data. */
export function serveSite(site: DemoSite, { snippet, connector, officeDirectory }: SiteSetup): Promise<Server> {
  const connect = createConnector({ ...connector, business: site.business, siteOrigin: `http://localhost:${site.port}` });
  const answerOffice = async (path: string, response: ServerResponse): Promise<void> => {
    if (path === "/office" || path === "/office/") {
      response.setHeader("content-security-policy", "frame-ancestors 'none'");
      send(response, 200, "text/html; charset=utf-8", await officePage(site));
      return;
    }
    if (path === "/office/fonts.css") {
      send(response, 200, types[".css"] ?? "", (await fontFaces(site)).join("\n"));
      return;
    }
    const [, file] = /^\/office\/((?:office|site)\.(?:js|css))$/.exec(path) ?? [];
    if (!file) {
      send(response, 404, "text/plain", "Not found");
      return;
    }
    send(response, 200, types[extname(file)] ?? "", await readFile(join(officeDirectory, file)));
  };
  const answer = async (path: string, response: ServerResponse): Promise<void> => {
    if (path === "/office" || path.startsWith("/office/")) {
      await answerOffice(path, response);
      return;
    }
    if (!/\.\w+$/.test(path)) {
      await connector.link?.refresh();
    }
    const page = site.pages(connector.engine.data())[path];
    if (page) {
      send(response, 200, "text/html; charset=utf-8", await html(site, path, page, snippet, site.questions?.(path, connector.engine.data())));
      return;
    }
    if (path === "/site.css") {
      send(response, 200, types[".css"] ?? "", await styles(site));
      return;
    }
    if (path === "/site.js") {
      send(response, 200, types[".js"] ?? "", await readFile(join(folder, `${site.key}.js`)));
      return;
    }
    const [, picture] = /^\/photos\/([a-zA-Z0-9]+\.jpg)$/.exec(path) ?? [];
    if (picture) {
      send(response, 200, types[".jpg"] ?? "", await readFile(join(folder, "photos", picture)));
      return;
    }
    const [, font, file] = /^\/fonts\/([a-z-]+)\/([a-z0-9-]+\.woff2)$/.exec(path) ?? [];
    if (font && file && site.fonts.some((name) => name.startsWith(font))) {
      send(response, 200, types[extname(file)] ?? "", await readFile(join(fontFolder(font), "files", file)));
      return;
    }
    const lost: DemoPage = { title: "Page not found", description: "This page does not exist.", body: '<section class="lost"><h1>This page does not exist.</h1><p><a href="/">Back to the home page</a></p></section>' };
    send(response, 404, "text/html; charset=utf-8", await html(site, path, lost, snippet));
  };
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    if (pathname.startsWith("/office/api/")) {
      void connect(request, response, pathname.slice("/office/api/".length));
      return;
    }
    answer(pathname, response).catch(() => send(response, 404, "text/plain", "Not found"));
  });
  return new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(site.port, "localhost", () => done(server));
  });
}
