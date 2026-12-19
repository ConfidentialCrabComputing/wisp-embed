const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function verificationFor(serviceURL: string): "off" | undefined {
  if (loopbackHosts.has(new URL(serviceURL).hostname)) {
    return "off";
  }
  return undefined;
}
