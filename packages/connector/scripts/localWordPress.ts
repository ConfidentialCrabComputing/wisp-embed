import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { proposalSchema } from "../src/contract.js";
import type { Proposal } from "../src/contract.js";

const port = process.env.WISP_SHOP_PORT;
if (!port || port === "8480") {
  throw new Error("These checks change the whole site. Start a second one, and give its port as WISP_SHOP_PORT.");
}
export const shop = `http://localhost:${port}`;
export const api = `${shop}/wp-json/wisp/v1`;
const compose = fileURLToPath(new URL("../wordpress/compose.yaml", import.meta.url));
export async function php(code: string): Promise<string> {
  const { stdout } = await promisify(execFile)("docker", ["compose", "-f", compose, "run", "--rm", "-T", "cli", "php", "-d", "memory_limit=512M", "/usr/local/bin/wp", "eval", code]);
  return stdout.trim();
}

export interface Person {
  headers: Record<string, string>;
}

export async function signIn(name: string): Promise<Person> {
  const first = await fetch(`${shop}/wp-login.php`);
  const jar = new Map<string, string>();
  const keep = (answer: Response) => answer.headers.getSetCookie().forEach((line) => jar.set(line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).split(";")[0] ?? ""));
  const cookie = () => [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
  keep(first);
  keep(await fetch(`${shop}/wp-login.php`, { method: "POST", redirect: "manual", headers: { cookie: cookie() }, body: new URLSearchParams({ log: name, pwd: name, testcookie: "1" }) }));
  const nonce = await (await fetch(`${shop}/wp-admin/admin-ajax.php?action=rest-nonce`, { headers: { cookie: cookie() } })).text();
  return { headers: { cookie: cookie(), "x-wp-nonce": nonce, "content-type": "application/json" } };
}

export async function staff(person: Person, method: "GET" | "POST", path: string, body?: object) {
  const answer = await fetch(`${api}/${path}`, { method, headers: person.headers, body: body && JSON.stringify(body) });
  return { status: answer.status, body: (await answer.json()) as unknown };
}

export const propose = async (person: Person, tool: string, args: object): Promise<Proposal> => proposalSchema.parse((await staff(person, "POST", "proposals", { tool, arguments: args })).body);
export const apply = (person: Person, proposal: Proposal, values: object = {}) => staff(person, "POST", `proposals/${proposal.proposalID}/apply`, { values: { outcome: proposal.outcomes.at(-1)?.key, ...values } });
