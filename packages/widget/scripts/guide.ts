import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { documents, reports } from "../guide/documents.js";
import { documentPage, layout, openPage, shelfPage, testPage } from "../guide/pages.js";
import { businesses, tools } from "../guide/places.js";
import { search } from "../guide/search.js";

const port = 4500;
const statusTimeoutMs = 2500;
const folder = fileURLToPath(new URL("../guide/public/", import.meta.url));
const { resolve } = createRequire(import.meta.url);
const fonts = [...new Set(["instrument-sans", ...businesses.flatMap((business) => business.fonts.map((font) => font.split("/")[0] ?? ""))])];
const types: Record<string, string> = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png", ".woff2": "font/woff2" };

const fontFolder = (name: string) => dirname(resolve(`@fontsource-variable/${name}/index.css`));

async function fontFaces(): Promise<string> {
  const faces = await Promise.all(fonts.map(async (name) => (await readFile(join(fontFolder(name), "index.css"), "utf8")).replaceAll("url(./files/", `url(/fonts/${name}/`)));
  return faces.join("\n");
}

async function isUp(address: string): Promise<boolean> {
  try {
    const answer = await fetch(address, { redirect: "manual", signal: AbortSignal.timeout(statusTimeoutMs) });
    await answer.body?.cancel();
    return answer.status < 500;
  } catch {
    return false;
  }
}

async function status(): Promise<Record<string, boolean>> {
  const addresses = [...businesses.flatMap((business) => [business.site, business.office]), ...tools.map((tool) => tool.address)];
  return Object.fromEntries(await Promise.all(addresses.map(async (address) => [address, await isUp(address)] as const)));
}

function page(path: string): string | undefined {
  if (path === "/") {
    return layout("Ouvrir", "/", openPage());
  }
  if (path === "/tester") {
    return layout("Tester", "/tester", testPage());
  }
  if (path === "/lire") {
    return layout("Lire", "/lire", shelfPage());
  }
  const guide = documents.find((entry) => path === `/lire/${entry.documentID}`);
  return guide && layout(guide.title, "/lire", documentPage(guide));
}

/** The file behind an address: a font, a screenshot of a tester or a file of this site. Only names made of letters, digits and dashes are read. */
function fileOf(path: string): string | undefined {
  const [, font = "", face = ""] = /^\/fonts\/([a-z-]+)\/([\w-]+\.woff2)$/.exec(path) ?? [];
  if (fonts.includes(font)) {
    return join(fontFolder(font), "files", face);
  }
  const [, round = "", tester = "", shot = ""] = /^\/captures\/([123])\/(astra|fable)\/(\d+\.png)$/.exec(path) ?? [];
  if (shot) {
    return join(reports, ["", "", "round2", "round3"][Number(round)] ?? "", "shots", tester, shot);
  }
  if (/^\/(?:guide\.(?:css|js)|shots\/[\w-]+\.jpg)$/.test(path)) {
    return join(folder, path);
  }
  return undefined;
}

function send(response: ServerResponse, code: number, type: string, body: string | Buffer): void {
  response.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  response.end(body);
}

async function answer(url: URL, response: ServerResponse): Promise<void> {
  if (url.pathname === "/status") {
    send(response, 200, "application/json", JSON.stringify(await status()));
    return;
  }
  if (url.pathname === "/search") {
    send(response, 200, "application/json", JSON.stringify(search(url.searchParams.get("q") ?? "")));
    return;
  }
  if (url.pathname === "/fonts.css") {
    send(response, 200, types[".css"] ?? "", await fontFaces());
    return;
  }
  const html = page(url.pathname);
  if (html) {
    send(response, 200, "text/html; charset=utf-8", html);
    return;
  }
  const file = fileOf(url.pathname);
  if (!file) {
    send(response, 404, "text/html; charset=utf-8", layout("Page inconnue", "", '<section class="intro"><h1>Cette page n’existe pas</h1><p><a href="/">Revenir à l’accueil</a></p></section>'));
    return;
  }
  send(response, 200, types[extname(file)] ?? "application/octet-stream", await readFile(file));
}

createServer((request, response) => {
  answer(new URL(request.url ?? "/", `http://localhost:${port}`), response).catch(() => send(response, 404, "text/plain; charset=utf-8", "Introuvable"));
}).listen(port, "127.0.0.1", () => process.stdout.write(`Guide  http://localhost:${port}\n`));
