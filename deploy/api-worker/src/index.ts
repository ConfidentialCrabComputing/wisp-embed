/*
 * api.embed.usewisp.io: forwards every request to the Embed service on
 * Phala, so customers keep one address when the Phala node changes. It sees
 * what any TLS terminator sees (ADR 0001): the two routes, the channel id,
 * padded sizes and timing, never content. Bodies and streams pass through
 * unbuffered.
 */
export default {
  fetch(request: Request, env: { ORIGIN: string }): Promise<Response> {
    const url = new URL(request.url);
    return fetch(new Request(env.ORIGIN + url.pathname + url.search, request), { redirect: "manual" });
  },
};
