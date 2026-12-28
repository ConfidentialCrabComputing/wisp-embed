import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import type { Page } from "playwright";

const port = process.env.WISP_SHOP_PORT;
if (!port || port === "8460") {
  throw new Error("These checks change the whole shop. Start a second one, and give its port as WISP_SHOP_PORT.");
}
export const shop = `http://localhost:${port}`;
const compose = fileURLToPath(new URL("../prestashop/compose.yaml", import.meta.url));

export async function inShop(...command: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)("docker", ["compose", "-f", compose, "exec", "-T", "-u", "www-data", "shop", ...command]);
  return stdout.trim();
}

/** Runs PHP that knows the settings and the database of the shop, without a signed-in person. */
export const php = (code: string) => inShop("php", "-d", "memory_limit=1G", "-r", `require '/var/www/html/config/config.inc.php'; ${code}`);

export interface Employee {
  page: Page;
  call: (method: "GET" | "POST", path: string, body?: object) => Promise<{ status: number; body: unknown }>;
}

const browser = await chromium.launch();
export const closeBrowser = () => browser.close();

/** Signs an employee in to the real back office, and calls the module from its page as the staff panel does. */
export async function signIn(email: string, password: string): Promise<Employee> {
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
  await page.goto(`${shop}/admin-local/`);
  await page.locator('input[type="email"]').first().fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((address) => !address.pathname.endsWith("/login"));
  const call: Employee["call"] = (method, path, body) =>
    page.evaluate(
      async ([way, route, sent]) => {
        const { wispStaff } = window as unknown as { wispStaff?: { base: string } };
        if (!wispStaff) {
          return { status: 0, body: "no staff script" };
        }
        const answer = await fetch(`${wispStaff.base}/${route}`, { method: way, headers: { "content-type": "application/json", "x-wisp-staff": "1" }, body: sent });
        const text = await answer.text();
        try {
          return { status: answer.status, body: JSON.parse(text) as unknown };
        } catch {
          return { status: answer.status, body: text.slice(0, 300) };
        }
      },
      [method, path, body && JSON.stringify(body)] as const,
    );
  return { page, call };
}
