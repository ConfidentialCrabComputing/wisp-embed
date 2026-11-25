import { builtinEnvironments } from "vitest/environments";
import type { Environment } from "vitest/environments";

const kept = ["Blob", "File", "FormData", "fetch", "Request", "Response", "Headers", "URL", "URLSearchParams", "AbortController", "AbortSignal", "TextEncoder", "TextDecoder", "ReadableStream", "WritableStream", "TransformStream"];

const environment: Environment = {
  ...builtinEnvironments.jsdom,
  name: "jsdom",
  viteEnvironment: "ssr",
  setup: async (global, options) => {
    const node = Object.fromEntries(kept.map((name) => [name, (global as Record<string, unknown>)[name]]));
    const jsdom = await builtinEnvironments.jsdom.setup(global, options);
    for (const [name, value] of Object.entries(node)) {
      Object.defineProperty(global, name, { value, configurable: true, writable: true });
    }
    return jsdom;
  },
};

export default environment;
