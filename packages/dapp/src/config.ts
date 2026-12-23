export type PortfolioSource = "fixtures" | "wallet";

export interface DappConfig {
  serviceURL: string;
  assistantID: string;
  portfolio: PortfolioSource;
  verification?: "off";
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopback(url: URL): boolean {
  return loopbackHosts.has(url.hostname);
}

function serviceURLOf(value: unknown): URL {
  if (typeof value !== "string") {
    throw new Error("config.json needs serviceURL");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("serviceURL must be an absolute URL, such as https://embed.example.com");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url))) {
    throw new Error("serviceURL must use https, or http on the loopback interface");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("serviceURL must be an origin, with no path");
  }
  return url;
}

/*
 * Reads the config.json that the static host serves next to index.html. It
 * names only public values: the service URL and the public Assistant ID.
 * Verification can be off only when the page and the service both run on
 * the loopback interface, as in the local check.
 */
export function parseConfig(value: unknown, pageURL: string): DappConfig {
  if (typeof value !== "object" || value === null) {
    throw new Error("config.json must be a JSON object");
  }
  const fields = value as Record<string, unknown>;
  const serviceURL = serviceURLOf(fields.serviceURL);
  if (typeof fields.assistantID !== "string" || !uuidPattern.test(fields.assistantID)) {
    throw new Error("config.json needs assistantID, the UUID of a public Assistant");
  }
  if (fields.portfolio !== undefined && fields.portfolio !== "fixtures" && fields.portfolio !== "wallet") {
    throw new Error('portfolio must be "fixtures" or "wallet"');
  }
  const config: DappConfig = { serviceURL: serviceURL.origin, assistantID: fields.assistantID, portfolio: fields.portfolio ?? "wallet" };
  if (fields.verification === undefined) {
    return config;
  }
  if (fields.verification !== "off" || !isLoopback(serviceURL) || !isLoopback(new URL(pageURL))) {
    throw new Error('verification can only be "off", for a page and a service on the loopback interface');
  }
  return { ...config, verification: "off" };
}

export async function loadConfig(pageURL: string): Promise<DappConfig> {
  const response = await fetch(new URL("config.json", pageURL));
  if (!response.ok) {
    throw new Error(`config.json answered HTTP ${response.status}`);
  }
  return parseConfig(await response.json(), pageURL);
}
