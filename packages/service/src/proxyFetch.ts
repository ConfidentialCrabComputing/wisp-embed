export interface ProxyEndpoint {
  proxyURL: string;
  assertProxyAttested: () => void;
}

export function organizationHeader(clerkOrganizationID: string | undefined): Record<string, string> {
  if (clerkOrganizationID === undefined) {
    return {};
  }
  return { "x-wisp-org": clerkOrganizationID };
}

export function proxyFetch(proxy: ProxyEndpoint, path: string, init: RequestInit): Promise<Response> {
  proxy.assertProxyAttested();
  return fetch(`${proxy.proxyURL}${path}`, init);
}
