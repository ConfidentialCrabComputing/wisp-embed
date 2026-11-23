import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";

const environment = {
  DATABASE_URL: "postgres://localhost/embed",
  PROXY_URL: "https://proxy.example/",
  OIDC_ISSUER: "https://clerk.example",
  OIDC_CLIENT_ID: "client",
  PROXY_REFRESH_TOKEN: "secret-refresh-token",
  ROOT_KEY: "ab".repeat(32),
};

describe("parseConfig", () => {
  it("reads the environment with defaults and trims trailing slashes", () => {
    expect(parseConfig(environment)).toEqual({
      host: "127.0.0.1",
      port: 8787,
      databaseURL: "postgres://localhost/embed",
      proxyURL: "https://proxy.example",
      modelCataloguePath: expect.stringMatching(/packages\/service\/catalogue\.json$/),
      oidcIssuer: "https://clerk.example",
      oidcClientID: "client",
      proxyRefreshToken: "secret-refresh-token",
      stallTimeoutMs: 60000,
      turnTimeoutMs: 300000,
      retentionSweepMs: 60000,
      channelLimits: { maxChannels: 10000, maxOpenResponses: 2000, maxPendingUploads: 64, handshakesPerSecond: 10, handshakeBurst: 30, maxPendingQuotes: 16 },
      dstackEndpoint: undefined,
      rootKey: Buffer.alloc(32, 0xab),
      operatorToken: undefined,
    });
    expect(parseConfig({ ...environment, PROXY_URL: "http://127.0.0.1:9000", PORT: "0", STALL_TIMEOUT_MS: "500" })).toMatchObject({ proxyURL: "http://127.0.0.1:9000", port: 0, stallTimeoutMs: 500 });
    const channel = { MAX_CHANNELS: "5", MAX_OPEN_RESPONSES: "4", MAX_PENDING_UPLOADS: "3", HANDSHAKES_PER_SECOND: "0.5", HANDSHAKE_BURST: "3", MAX_PENDING_QUOTES: "2", DSTACK_ENDPOINT: "/var/run/dstack.sock" };
    expect(parseConfig({ ...environment, ...channel })).toMatchObject({
      channelLimits: { maxChannels: 5, maxOpenResponses: 4, maxPendingUploads: 3, handshakesPerSecond: 0.5, handshakeBurst: 3, maxPendingQuotes: 2 },
      dstackEndpoint: "/var/run/dstack.sock",
    });
    const operatorToken = "o".repeat(32);
    expect(parseConfig({ ...environment, OPERATOR_TOKEN: operatorToken })).toMatchObject({ operatorToken });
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
    expect(() => parseConfig({ ...environment, PROXY_REFRESH_TOKEN: undefined, MODEL_CATALOGUE_PATH: "" })).toThrow(
      "Invalid or missing environment variables: MODEL_CATALOGUE_PATH, PROXY_REFRESH_TOKEN",
    );
    expect(() => parseConfig({ ...environment, ROOT_KEY: "ab".repeat(31), OPERATOR_TOKEN: "short" })).toThrow("Invalid or missing environment variables: ROOT_KEY, OPERATOR_TOKEN");
    expect(() => parseConfig({ ...environment, PROXY_URL: "not a url secret-refresh-token" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
    expect(() => parseConfig({ ...environment, PROXY_URL: "//user:secret-refresh-token@proxy.example" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
    expect(() => parseConfig({ ...environment, OIDC_ISSUER: "" })).toThrow(/^Invalid or missing environment variables: OIDC_ISSUER$/);
  });
});
