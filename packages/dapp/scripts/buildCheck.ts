import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

export interface BuiltFile {
  path: string;
  text: string;
}

const forbidden: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /wek_[A-Za-z0-9_-]{16,}/, reason: "an API key" },
  { pattern: /\/api\/session-token/, reason: "a Session Token route of a backend" },
  { pattern: /\/session-tokens\b/, reason: "the Session Token route that needs an API key" },
  { pattern: /\/v1\/api-keys/, reason: "the API key route of an Organization" },
  { pattern: /\/v1\/operator\//, reason: "an Operator route" },
  { pattern: /\/v1\/(organization|usage|approved-members|models|assistants\/check)\b/, reason: "an Organization route" },
  { pattern: /\/v1\/assistants(\/\$\{[^}]*\})?[`"']/, reason: "an Assistant management route" },
  { pattern: /\/(knowledge-base|public-access|end-user-conversations)\b/, reason: "an Organization route" },
  { pattern: /EMBED_API_KEY|x-wisp-api-key/i, reason: "an API key setting" },
];

export async function readBuild(directory: string): Promise<BuiltFile[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Promise.all(paths.map(async (path) => ({ path, text: await readFile(path, "utf8") })));
}

/*
 * Lists what a static build must not carry: an API key, a Session Token
 * route of a backend or of the service, or an Organization route. The
 * browser Session Token route, browser-session-tokens, is allowed.
 */
export function buildProblems(files: readonly BuiltFile[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const text = file.text.replaceAll("/browser-session-tokens", "/browser-tokens");
    for (const rule of forbidden) {
      if (rule.pattern.test(text)) {
        problems.push(`${file.path} holds ${rule.reason}`);
      }
    }
    if (basename(file.path) === "config.json") {
      problems.push(`${file.path} is in the build; the static host writes it`);
    }
  }
  return problems;
}
