import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";

const environment = {
  DATABASE_URL: "postgres://localhost/embed",
  PROXY_URL: "https://proxy.example/",
  PROXY_SERVICE_CREDENTIAL: "secret-service-credential-0123456789",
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
      proxyServiceCredential: "secret-service-credential-0123456789",
      stallTimeoutMs: 60000,
      turnMaxMs: 300000,
      retentionSweepMs: 60000,
      organizationRequestAttempts: { perSecond: 2, burst: 10, maxPendingQuotes: 2 },
      browserTokenIssuance: { perChannel: { perSecond: 1, burst: 5 }, global: { perSecond: 100, burst: 200 }, perAssistant: { perSecond: 2, burst: 120 } },
      channelLimits: { maxChannels: 10000, maxOpenResponses: 4000, maxPendingUploads: 64, maxSmallPendingUploads: 512, handshakesPerSecond: 10, handshakeBurst: 30, maxPendingQuotes: 16 },
      dstackEndpoint: undefined,
      rootKey: Buffer.alloc(32, 0xab),
      operatorToken: undefined,
      proxyAttestation: {
        pinsURL: "https://pins.usewisp.io/signed-pins.json",
        pinsPublicKey: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAZEnCiKij/IfKa94PEzg3CCtzPfAIwpeY12olOoR76Js=\n-----END PUBLIC KEY-----\n",
        pccsURL: "https://pccs.phala.network/tdx/certification/v4",
        intervalMs: 900000,
        retryMs: 30000,
      },
      embeddingModelDirectory: expect.stringMatching(/packages\/service\/models\/multilingual-e5-small$/),
      knowledgeMinScore: 0.82,
      knowledgeCacheBytes: 536_870_912,
      transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 30_000 },
      realtimeTranscription: { modelID: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime" },
    });
    expect(parseConfig({ ...environment, REALTIME_TRANSCRIPTION_MODEL: "rt, tinfoil, upstream-rt" })).toMatchObject({ realtimeTranscription: { modelID: "rt", provider: "tinfoil", upstreamModel: "upstream-rt" } });
    expect(() => parseConfig({ ...environment, REALTIME_TRANSCRIPTION_MODEL: "rt,tinfoil" })).toThrow();
    expect(parseConfig({ ...environment, TRANSCRIPTION_MODEL: "voxtral, redpill, mistralai/voxtral-small-24b-2507", TRANSCRIPTION_TIMEOUT_MS: "10000" })).toMatchObject({
      transcription: { modelID: "voxtral", provider: "redpill", upstreamModel: "mistralai/voxtral-small-24b-2507", timeoutMs: 10_000 },
    });
    for (const TRANSCRIPTION_MODEL of ["whisper", "whisper,redpill", "a,b,c,d", ",redpill,x"]) {
      expect(() => parseConfig({ ...environment, TRANSCRIPTION_MODEL }), TRANSCRIPTION_MODEL).toThrow();
    }
    expect(parseConfig({ ...environment, KNOWLEDGE_MIN_SCORE: "0.9", KNOWLEDGE_CACHE_BYTES: "1048576" })).toMatchObject({ knowledgeMinScore: 0.9, knowledgeCacheBytes: 1_048_576 });
    expect(() => parseConfig({ ...environment, KNOWLEDGE_MIN_SCORE: "1.5" })).toThrow();
    expect(() => parseConfig({ ...environment, KNOWLEDGE_CACHE_BYTES: "0" })).toThrow();
    expect(parseConfig({ ...environment, PROXY_URL: "http://127.0.0.1:9000", PORT: "0", STALL_TIMEOUT_MS: "500" })).toMatchObject({ proxyURL: "http://127.0.0.1:9000", port: 0, stallTimeoutMs: 500 });
    const channel = { MAX_CHANNELS: "5", MAX_OPEN_RESPONSES: "4", MAX_PENDING_UPLOADS: "3", MAX_SMALL_PENDING_UPLOADS: "7", HANDSHAKES_PER_SECOND: "0.5", HANDSHAKE_BURST: "3", MAX_PENDING_QUOTES: "2", DSTACK_ENDPOINT: "/var/run/dstack.sock" };
    expect(parseConfig({ ...environment, ...channel })).toMatchObject({
      organizationRequestAttempts: { perSecond: 2, burst: 10, maxPendingQuotes: 2 },
      channelLimits: { maxChannels: 5, maxOpenResponses: 4, maxPendingUploads: 3, maxSmallPendingUploads: 7, handshakesPerSecond: 0.5, handshakeBurst: 3, maxPendingQuotes: 2 },
      dstackEndpoint: "/var/run/dstack.sock",
    });
    const mints = { BROWSER_MINTS_PER_CHANNEL_PER_SECOND: "0.5", BROWSER_MINT_CHANNEL_BURST: "2", BROWSER_MINTS_PER_SECOND: "50", BROWSER_MINT_BURST: "60", BROWSER_MINTS_PER_ASSISTANT_PER_SECOND: "4", BROWSER_MINT_ASSISTANT_BURST: "300" };
    expect(parseConfig({ ...environment, ...mints })).toMatchObject({ browserTokenIssuance: { perChannel: { perSecond: 0.5, burst: 2 }, global: { perSecond: 50, burst: 60 }, perAssistant: { perSecond: 4, burst: 300 } } });
    expect(() => parseConfig({ ...environment, BROWSER_MINT_BURST: "0" })).toThrow();
    const operatorToken = "o".repeat(32);
    expect(parseConfig({ ...environment, OPERATOR_TOKEN: operatorToken })).toMatchObject({ operatorToken });
  });

  it("reads the proxy attestation settings, off only for a proxy on loopback", () => {
    const settings = {
      PROXY_PINS_URL: "http://127.0.0.1:9000/signed-pins.json",
      PROXY_PINS_PUBLIC_KEY: "ZEnCiKij/IfKa94PEzg3CCtzPfAIwpeY12olOoR76Js=",
      PCCS_URL: "https://pccs.example/tdx/certification/v4/",
      PROXY_ATTESTATION_INTERVAL_MS: "60000",
      PROXY_ATTESTATION_RETRY_MS: "5000",
    };
    expect(parseConfig({ ...environment, ...settings }).proxyAttestation).toEqual({
      pinsURL: "http://127.0.0.1:9000/signed-pins.json",
      pinsPublicKey: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAZEnCiKij/IfKa94PEzg3CCtzPfAIwpeY12olOoR76Js=\n-----END PUBLIC KEY-----\n",
      pccsURL: "https://pccs.example/tdx/certification/v4",
      intervalMs: 60000,
      retryMs: 5000,
    });
    for (const proxyURL of ["http://127.0.0.1:9000", "http://localhost:9000", "http://[::1]:9000"]) {
      expect(parseConfig({ ...environment, PROXY_URL: proxyURL, PROXY_ATTESTATION: "off" }).proxyAttestation).toBe("off");
    }
    for (const proxyURL of ["https://proxy.example", "https://127.0.0.1.example", "https://localhost.example"]) {
      expect(() => parseConfig({ ...environment, PROXY_URL: proxyURL, PROXY_ATTESTATION: "off" })).toThrow(/^Invalid or missing environment variables: PROXY_ATTESTATION$/);
    }
    expect(() => parseConfig({ ...environment, PROXY_URL: "not a url", PROXY_ATTESTATION: "off" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
  });

  it("refuses attestation intervals above 15 minutes and unusable attestation settings", () => {
    expect(parseConfig({ ...environment, PROXY_ATTESTATION_INTERVAL_MS: "900000" }).proxyAttestation).toMatchObject({ intervalMs: 900000 });
    const invalid: Record<string, string>[] = [
      { PROXY_ATTESTATION_INTERVAL_MS: "900001" },
      { PROXY_ATTESTATION_RETRY_MS: "0" },
      { PROXY_ATTESTATION: "maybe" },
      { PROXY_PINS_PUBLIC_KEY: "not a key" },
      { PROXY_PINS_URL: "http://pins.example/signed-pins.json" },
      { PCCS_URL: "https://pccs.example/?fmspc=1" },
    ];
    for (const change of invalid) {
      expect(() => parseConfig({ ...environment, ...change })).toThrow(`Invalid or missing environment variables: ${Object.keys(change)[0]}`);
    }
  });

  it("names the invalid variables without echoing their values", () => {
    const invalid = [
      { ...environment, PROXY_URL: "http://proxy.example" },
      { ...environment, PROXY_SERVICE_CREDENTIAL: "secret service credential 0123456789" },
      { ...environment, PROXY_URL: "https://proxy.example/?key=1" },
    ];
    expect(() => parseConfig(invalid[0] ?? {})).toThrow("Invalid or missing environment variables: PROXY_URL");
    expect(() => parseConfig(invalid[1] ?? {})).toThrow(/^Invalid or missing environment variables: PROXY_SERVICE_CREDENTIAL$/);
    expect(() => parseConfig(invalid[2] ?? {})).toThrow("PROXY_URL");
    expect(() => parseConfig({ ...environment, PROXY_SERVICE_CREDENTIAL: undefined, MODEL_CATALOGUE_PATH: "" })).toThrow(
      "Invalid or missing environment variables: MODEL_CATALOGUE_PATH, PROXY_SERVICE_CREDENTIAL",
    );
    expect(() => parseConfig({ ...environment, ROOT_KEY: "ab".repeat(31), OPERATOR_TOKEN: "short" })).toThrow("Invalid or missing environment variables: ROOT_KEY, OPERATOR_TOKEN");
    expect(() => parseConfig({ ...environment, PROXY_URL: "not a url secret-service-credential-0123456789" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
    expect(() => parseConfig({ ...environment, PROXY_URL: "//user:secret-service-credential-0123456789@proxy.example" })).toThrow(/^Invalid or missing environment variables: PROXY_URL$/);
    for (const credential of ["", "a".repeat(31), `${"a".repeat(32)}\n`, `${"a".repeat(32)}\u0000`, `${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`, `${"a".repeat(20)}.${"b".repeat(20)}.`, `${"a".repeat(32)}.secret`]) {
      expect(() => parseConfig({ ...environment, PROXY_SERVICE_CREDENTIAL: credential }), JSON.stringify(credential)).toThrow(/^Invalid or missing environment variables: PROXY_SERVICE_CREDENTIAL$/);
    }
  });

  it("takes the root from dstack only without overrides, a simulator or an unverified database", () => {
    const { ROOT_KEY, ...withoutRoot } = environment;
    const production = { ...withoutRoot, ROOT_KEY_SOURCE: "dstack", DATABASE_URL: "postgres://db.example/embed?sslmode=verify-full" };
    expect(parseConfig(production)).toMatchObject({ rootKey: "dstack" });
    expect(parseConfig(production).silent).toBeUndefined();
    expect(parseConfig({ ...production, SILENT_MODE: "on" }).silent).toBe(true);
    expect(() => parseConfig(withoutRoot)).toThrow(/^Invalid or missing environment variables: ROOT_KEY$/);
    const refused: Record<string, string>[] = [
      { ROOT_KEY },
      { DSTACK_ENDPOINT: "http://127.0.0.1:8090" },
      { DSTACK_SIMULATOR_ENDPOINT: "http://127.0.0.1:8090" },
      { DATABASE_URL: "postgres://db.example/embed" },
      { DATABASE_URL: "postgres://db.example/embed?sslmode=require" },
      { DATABASE_URL: "postgres://db.example/embed?sslmode=verify-full&sslmode=no-verify" },
      { PROXY_ATTESTATION: "off", PROXY_URL: "http://127.0.0.1:9000" },
    ];
    for (const change of refused) {
      expect(() => parseConfig({ ...production, ...change }), JSON.stringify(change)).toThrow(`Invalid or missing environment variables: ${Object.keys(change)[0]}`);
    }
  });

  it("enables Member authentication only when every dedicated setting is present", () => {
    const member = {
      MEMBER_JWT_ISSUER: "https://clerk.example",
      MEMBER_JWKS_URL: "https://clerk.example/.well-known/jwks.json",
      MEMBER_JWT_AUDIENCE: "wisp-embed-console",
      CONSOLE_ORIGINS: "https://console.example, https://staging-console.example",
    };
    expect(parseConfig({ ...environment, ...member }).memberAuth).toEqual({
      issuer: "https://clerk.example",
      jwksURL: "https://clerk.example/.well-known/jwks.json",
      audience: "wisp-embed-console",
      origins: new Set(["https://console.example", "https://staging-console.example"]),
    });
    const partials = [
      { MEMBER_JWKS_URL: member.MEMBER_JWKS_URL, MEMBER_JWT_AUDIENCE: member.MEMBER_JWT_AUDIENCE, CONSOLE_ORIGINS: member.CONSOLE_ORIGINS },
      { MEMBER_JWT_ISSUER: member.MEMBER_JWT_ISSUER, MEMBER_JWT_AUDIENCE: member.MEMBER_JWT_AUDIENCE, CONSOLE_ORIGINS: member.CONSOLE_ORIGINS },
      { MEMBER_JWT_ISSUER: member.MEMBER_JWT_ISSUER, MEMBER_JWKS_URL: member.MEMBER_JWKS_URL, CONSOLE_ORIGINS: member.CONSOLE_ORIGINS },
      { MEMBER_JWT_ISSUER: member.MEMBER_JWT_ISSUER, MEMBER_JWKS_URL: member.MEMBER_JWKS_URL, MEMBER_JWT_AUDIENCE: member.MEMBER_JWT_AUDIENCE },
    ];
    const missing = ["MEMBER_JWT_ISSUER", "MEMBER_JWKS_URL", "MEMBER_JWT_AUDIENCE", "CONSOLE_ORIGINS"];
    partials.forEach((partial, index) => {
      expect(() => parseConfig({ ...environment, ...partial })).toThrow(`Invalid or missing environment variables: ${missing[index]}`);
    });
    expect(() => parseConfig({ ...environment, ...member, CONSOLE_ORIGINS: "https://console.example/path" })).toThrow("CONSOLE_ORIGINS");
    expect(parseConfig({ ...environment, ...member, MEMBER_JWT_ISSUER: "https://clerk.example/" }).memberAuth?.issuer).toBe("https://clerk.example/");
    for (const insecure of ["http://console.example", "ftp://console.example", "chrome-extension://abc"]) {
      expect(() => parseConfig({ ...environment, ...member, CONSOLE_ORIGINS: insecure })).toThrow("CONSOLE_ORIGINS");
    }
    expect(parseConfig({ ...environment, ...member, CONSOLE_ORIGINS: "http://localhost:5173" }).memberAuth?.origins).toEqual(new Set(["http://localhost:5173"]));
  });

  it("lets a person start alone only with a positive limit, Member sign-in and passkeys", () => {
    const member = { MEMBER_JWT_ISSUER: "https://clerk.example", MEMBER_JWKS_URL: "https://clerk.example/jwks", MEMBER_JWT_AUDIENCE: "console", CONSOLE_ORIGINS: "https://embed.usewisp.io" };
    const passkeys = { PASSKEY_RP_ID: "embed.usewisp.io", PASSKEY_ORIGINS: "https://embed.usewisp.io" };
    const selfService = { SELF_SERVICE_MONTHLY_TOKENS: "4000000" };
    expect(parseConfig({ ...environment, ...member, ...passkeys, ...selfService }).selfServiceMonthlyTokens).toBe(4_000_000);
    expect(parseConfig({ ...environment, ...member, ...passkeys }).selfServiceMonthlyTokens).toBeUndefined();
    for (const partial of [selfService, { ...member, ...selfService }, { ...passkeys, ...selfService }, { ...member, ...passkeys, SELF_SERVICE_MONTHLY_TOKENS: "0" }]) {
      expect(() => parseConfig({ ...environment, ...partial })).toThrow("SELF_SERVICE_MONTHLY_TOKENS");
    }
  });

  it("enables passkeys with an RP ID equal to the hostname of each origin, both or neither", () => {
    const passkeys = { PASSKEY_RP_ID: "embed.usewisp.io", PASSKEY_ORIGINS: "https://embed.usewisp.io, https://embed.usewisp.io:8443" };
    expect(parseConfig({ ...environment, ...passkeys }).passkeys).toEqual({ rpID: "embed.usewisp.io", origins: ["https://embed.usewisp.io", "https://embed.usewisp.io:8443"] });
    expect(parseConfig(environment).passkeys).toBeUndefined();
    expect(() => parseConfig({ ...environment, PASSKEY_RP_ID: "embed.usewisp.io" })).toThrow("PASSKEY_RP_ID");
    expect(() => parseConfig({ ...environment, PASSKEY_ORIGINS: "https://embed.usewisp.io" })).toThrow("PASSKEY_RP_ID");
    for (const origin of ["https://usewisp.io", "https://staging.embed.usewisp.io", "https://embed.usewisp.io.evil.example", "http://embed.usewisp.io"]) {
      expect(() => parseConfig({ ...environment, ...passkeys, PASSKEY_ORIGINS: origin }), origin).toThrow("PASSKEY_ORIGINS");
    }
    expect(() => parseConfig({ ...environment, ...passkeys, PASSKEY_RP_ID: "https://embed.usewisp.io" })).toThrow("PASSKEY_RP_ID");
    expect(parseConfig({ ...environment, PASSKEY_RP_ID: "localhost", PASSKEY_ORIGINS: "http://localhost:5173" }).passkeys).toEqual({ rpID: "localhost", origins: ["http://localhost:5173"] });
  });

  it("names the Operators' Clerk Organization only beside the Member settings", () => {
    const member = {
      MEMBER_JWT_ISSUER: "https://clerk.example",
      MEMBER_JWKS_URL: "https://clerk.example/.well-known/jwks.json",
      MEMBER_JWT_AUDIENCE: "wisp-embed-console",
      CONSOLE_ORIGINS: "https://console.example",
    };
    expect(parseConfig({ ...environment, ...member, OPERATOR_CLERK_ORGANIZATION_ID: "org_Operators" }).memberAuth?.operatorOrganizationID).toBe("org_Operators");
    expect(parseConfig({ ...environment, ...member }).memberAuth?.operatorOrganizationID).toBeUndefined();
    expect(() => parseConfig({ ...environment, OPERATOR_CLERK_ORGANIZATION_ID: "org_Operators" })).toThrow("OPERATOR_CLERK_ORGANIZATION_ID");
    for (const invalid of ["Operators", "org_", "org_a-b"]) {
      expect(() => parseConfig({ ...environment, ...member, OPERATOR_CLERK_ORGANIZATION_ID: invalid })).toThrow("OPERATOR_CLERK_ORGANIZATION_ID");
    }
  });

  it("names the Console Copilot with both of its IDs, beside the Member settings only", () => {
    const member = {
      MEMBER_JWT_ISSUER: "https://clerk.example",
      MEMBER_JWKS_URL: "https://clerk.example/.well-known/jwks.json",
      MEMBER_JWT_AUDIENCE: "wisp-embed-console",
      CONSOLE_ORIGINS: "https://console.example",
    };
    const copilot = { COPILOT_ORGANIZATION_ID: "0B5E2A4C-1D7F-4E8A-9C3B-6F2D1A0E9B7C", COPILOT_ASSISTANT_ID: "5f0c7e2a-8b1d-4c3e-a9f6-2d7b1e0c4a8f" };
    expect(parseConfig({ ...environment, ...member, ...copilot }).copilot).toEqual({ organizationID: "0b5e2a4c-1d7f-4e8a-9c3b-6f2d1a0e9b7c", assistantID: "5f0c7e2a-8b1d-4c3e-a9f6-2d7b1e0c4a8f" });
    expect(parseConfig({ ...environment, ...member }).copilot).toBeUndefined();
    expect(() => parseConfig({ ...environment, ...member, COPILOT_ORGANIZATION_ID: copilot.COPILOT_ORGANIZATION_ID })).toThrow("COPILOT_ASSISTANT_ID");
    expect(() => parseConfig({ ...environment, ...member, COPILOT_ASSISTANT_ID: copilot.COPILOT_ASSISTANT_ID })).toThrow("COPILOT_ORGANIZATION_ID");
    expect(() => parseConfig({ ...environment, ...copilot })).toThrow("COPILOT_ASSISTANT_ID");
    expect(() => parseConfig({ ...environment, ...member, ...copilot, COPILOT_ASSISTANT_ID: "copilot" })).toThrow("COPILOT_ASSISTANT_ID");
  });
});
