import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";

const environment = {
  DATABASE_URL: "postgres://localhost/embed",
  PROXY_URL: "https://proxy.example/",
  MODEL: "qwen3-8-27b",
  OIDC_ISSUER: "https://clerk.example",
  OIDC_CLIENT_ID: "client",
  PROXY_REFRESH_TOKEN: "secret-refresh-token",
};

describe("parseConfig", () => {
  it("reads the environment with defaults and trims trailing slashes", () => {
    expect(parseConfig(environment)).toEqual({
      host: "127.0.0.1",
      port: 8787,
      databaseURL: "postgres://localhost/embed",
      proxyURL: "https://proxy.example",
      model: "qwen3-8-27b",
      oidcIssuer: "https://clerk.example",
      oidcClientID: "client",
      proxyRefreshToken: "secret-refresh-token",
      stallTimeoutMs: 60000,
    });
    expect(parseConfig({ ...environment, PROXY_URL: "http://127.0.0.1:9000", PORT: "0", STALL_TIMEOUT_MS: "500" })).toMatchObject({ proxyURL: "http://127.0.0.1:9000", port: 0, stallTimeoutMs: 500 });
  });

  it("names the invalid variables without echoing their values", () => {
    const invalid = [
      { ...environment, PROXY_URL: "http://proxy.example" },
      { ...environment, OIDC_ISSUER: "https://user:pass@clerk.example" },
      { ...environment, PROXY_URL: "https://proxy.example/?key=1" },
    ];
    expect(() => parseConfig(invalid[0] ?? {})).toThrow("Invalid or missing environment variables: PROXY_URL");
    expect(() => parseConfig(invalid[1] ?? {})).toThrow("OIDC_ISSUER");
    expect(() => parseConfig(invalid[2] ?? {})).toThrow("PROXY_URL");
    expect(() => parseConfig({ ...environment, PROXY_REFRESH_TOKEN: undefined, MODEL: "" })).toThrow("Invalid or missing environment variables: MODEL, PROXY_REFRESH_TOKEN");
    expect(() => parseConfig({ ...environment, PROXY_URL: "not a url secret-refresh-token" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
    expect(() => parseConfig({ ...environment, PROXY_URL: "//user:secret-refresh-token@proxy.example" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
    expect(() => parseConfig({ ...environment, OIDC_ISSUER: "" })).toThrow(/^Invalid or missing environment variables: OIDC_ISSUER$/);
  });
});
