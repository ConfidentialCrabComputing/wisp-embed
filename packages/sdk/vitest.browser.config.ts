import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/channel/vectors.test.ts", "tests/attestation/verifyHandshake.test.ts", "tests/attestation/verifierFailures.test.ts", "tests/attestation/embedChannel.test.ts", "tests/browser/**/*.test.ts"],
    globalSetup: ["tests/browser/attestationServers.ts"],
    testTimeout: 20000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] } }),
      instances: [{ browser: "chromium" }],
    },
  },
});
