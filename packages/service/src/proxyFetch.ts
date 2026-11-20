export interface ProxyEndpoint {
  proxyURL: string;
  assertProxyAttested: () => void;
}

export function proxyFetch(proxy: ProxyEndpoint, path: string, init: RequestInit): Promise<Response> {
  proxy.assertProxyAttested();
  return fetch(`${proxy.proxyURL}${path}`, init);
}
