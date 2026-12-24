const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const installationIDPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const localPanelPorts = { first: 4401, last: 4464 };

export function isInstallationID(value: string): boolean {
  return installationIDPattern.test(value);
}

export function isLocalPanelBase(base: string): boolean {
  const url = new URL(base);
  return url.protocol === "http:" && loopbackHosts.has(url.hostname);
}

function isLocalPanelPort(port: number): boolean {
  return port >= localPanelPorts.first && port <= localPanelPorts.last;
}

/*
 * The origin that serves one installation's panel, so that browser storage
 * and requests of two installations never share an origin. It is a subdomain
 * of the panel host, or, for a panel host on localhost, a port of localhost
 * that the last four digits of the installation ID spell in hexadecimal.
 */
export function panelOriginOf(base: string, installationID: string): string | undefined {
  if (!isInstallationID(installationID)) {
    return undefined;
  }
  const url = new URL(base);
  if (!isLocalPanelBase(base)) {
    return `https://${installationID}.${url.host}`;
  }
  const port = Number.parseInt(installationID.slice(-4), 16);
  if (!isLocalPanelPort(port)) {
    return undefined;
  }
  return `http://localhost:${port}`;
}

export function localInstallationID(randomID: string, port: number): string {
  return `${randomID.slice(0, -4)}${port.toString(16).padStart(4, "0")}`;
}

export function isPanelOrigin(base: string, origin: string): boolean {
  if (!URL.canParse(origin)) {
    return false;
  }
  const url = new URL(origin);
  if (isLocalPanelBase(base)) {
    return loopbackHosts.has(url.hostname) && isLocalPanelPort(Number(url.port));
  }
  const { host } = new URL(base);
  return url.host === host || url.host.endsWith(`.${host}`);
}
