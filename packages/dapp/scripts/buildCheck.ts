import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

export interface BuiltFile {
  path: string;
  text: string;
}

const forbidden: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /wek_[A-Za-z0-9_-]{16,}/, reason: "an API key" },
  { pattern: /\/api\/session-token/, reason: "a Session Token route of a backend" },
  { pattern: /EMBED_API_KEY|x-wisp-api-key/i, reason: "an API key setting" },
];

const browserRoutes: readonly RegExp[] = [
  /^\/v1\/handshake$/,
  /^\/v1\/c\/$/,
  /^\/v1\/assistants\/:p\/(browser-session-tokens|capabilities|dictations|realtime-dictations\/:p)$/,
  /^\/v1\/assistants\/:p\/conversations(\/:p\/(turns|contextual-updates|documents\/:p|images\/:p\/:p))?$/,
];

const quotedRoute = /(?<=["'`}])\/v1\/[^"'`\s]*/g;

export async function readBuild(directory: string): Promise<BuiltFile[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Promise.all(paths.map(async (path) => ({ path, text: await readFile(path, "utf8") })));
}

function isBrowserRoute(route: string): boolean {
  const shape = route.replaceAll(/\$\{[^}]*\}/g, ":p");
  return browserRoutes.some((pattern) => pattern.test(shape));
}

/*
 * Lists what a static build must not carry: an API key, a Session Token
 * route of a backend, a bundled config.json, or any service route that
 * opens a string or follows a template value, and is not one of the
 * browser routes of the SDK. A route
 * of an Organization, a Member or an Operator is therefore refused.
 */
export function buildProblems(files: readonly BuiltFile[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    for (const rule of forbidden) {
      if (rule.pattern.test(file.text)) {
        problems.push(`${file.path} holds ${rule.reason}`);
      }
    }
    for (const route of new Set(file.text.match(quotedRoute))) {
      if (!isBrowserRoute(route)) {
        problems.push(`${file.path} holds ${route}, which is not a browser route`);
      }
    }
    if (basename(file.path) === "config.json") {
      problems.push(`${file.path} is in the build; the static host writes it`);
    }
  }
  return problems;
}
