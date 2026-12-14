import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const report = {
  steps: [{ layer: "envelope", status: "passed" }],
  verified_facts: { config_repo: "tinfoilsh/confidential-model-router", code_digest: "d".repeat(64), code_tag: "v0.0.184", enclave_measurement: { platform: "sev-snp", launch: "x" }, freshness_expires_at: "2026-12-16T00:00:00Z", crypto_material: [] },
  metadata: { verified_at: "2026-12-14T00:00:00Z", host: "router-0.tinfoil.sh", verifier: { name: "@tinfoilsh/verifier", version: "2.1.0" } },
};

const mocks = vi.hoisted(() => {
  class AttestationError extends Error {
    readonly category = "attestation";
  }
  return {
    AttestationError,
    routerCreate: vi.fn(),
    enclaveCreate: vi.fn(),
    createRealtimeWebSocket: vi.fn(),
    clientOptions: [] as unknown[],
  };
});

vi.mock("tinfoil", () => ({
  RouterHTTPClient: { create: mocks.routerCreate },
  EnclaveHTTPClient: { create: mocks.enclaveCreate },
  findTinfoilError: (error: unknown) => {
    if (error instanceof mocks.AttestationError) {
      return error;
    }
    return undefined;
  },
}));

vi.mock("tinfoil/openai", () => ({
  OpenAIClient: vi.fn(function (_router: unknown, options: unknown) {
    mocks.clientOptions.push(options);
  }),
  createRealtimeWebSocket: mocks.createRealtimeWebSocket,
}));

const { classifyTinfoilError, connectTinfoil, redactedVerification, routerCheck, verifyEnclavePin } = await import("../../src/realtime/tinfoil.js");

class FakeWs extends EventEmitter {
  sent: string[] = [];
  closedWith: number | undefined;
  send(text: string) {
    this.sent.push(text);
  }
  close(code: number) {
    this.closedWith = code;
  }
}

const settings = { apiKey: "key", model: "voxtral-mini-4b-realtime", routerRepo: "tinfoilsh/confidential-model-router", now: () => performance.now() };

describe("the Tinfoil connection", () => {
  beforeEach(() => {
    mocks.routerCreate.mockReset();
    mocks.createRealtimeWebSocket.mockReset();
    mocks.clientOptions.length = 0;
  });

  it("keeps only the public facts of a verification report", () => {
    expect(redactedVerification(report)).toEqual({
      host: "router-0.tinfoil.sh",
      steps: [{ layer: "envelope", status: "passed" }],
      configRepo: "tinfoilsh/confidential-model-router",
      codeTag: "v0.0.184",
      codeDigest: "d".repeat(64),
      platform: "sev-snp",
      freshnessExpiresAt: "2026-12-16T00:00:00Z",
      verifiedAt: "2026-12-14T00:00:00Z",
      verifier: "@tinfoilsh/verifier 2.1.0",
    });
  });

  it("refuses a router of another repository inside verification", () => {
    const check = routerCheck("tinfoilsh/confidential-model-router");
    expect(() => check(report.verified_facts)).not.toThrow();
    expect(() => check({ ...report.verified_facts, config_repo: "someone/else" })).toThrow("not the preregistered");
  });

  it("classifies an attestation failure as verification and anything else as network", () => {
    expect(classifyTinfoilError(new mocks.AttestationError("bad quote"))).toBe("verification");
    expect(classifyTinfoilError(new Error("reset"))).toBe("network");
  });

  it("verifies through the SDK with the repository check, then sends the key with no retry", async () => {
    mocks.routerCreate.mockResolvedValue({ currentVerification: () => report, reverify: async () => report, close: async () => undefined });
    const connection = await connectTinfoil(settings);
    expect(mocks.routerCreate.mock.calls[0]?.[0]).toHaveProperty("verificationCheck");
    expect(mocks.clientOptions).toEqual([{ apiKey: "key", maxRetries: 0 }]);
    expect(connection.verification.configRepo).toBe("tinfoilsh/confidential-model-router");
    expect((await connection.reverify()).host).toBe("router-0.tinfoil.sh");
  });

  it("turns a failed router verification into a verification error and never builds a client", async () => {
    mocks.routerCreate.mockRejectedValue(new mocks.AttestationError("wrong repository"));
    await expect(connectTinfoil(settings)).rejects.toMatchObject({ kind: "verification" });
    expect(mocks.clientOptions).toEqual([]);
  });

  it("adapts the pinned realtime socket", async () => {
    const ws = new FakeWs();
    const session = Object.assign(new EventEmitter(), { socket: ws });
    mocks.routerCreate.mockResolvedValue({ currentVerification: () => report, reverify: async () => report, close: async () => undefined });
    mocks.createRealtimeWebSocket.mockResolvedValue(session);
    const connection = await connectTinfoil(settings);
    const opened = await connection.open();
    const messages: string[] = [];
    const closes: string[] = [];
    const errors: string[] = [];
    opened.socket.onMessage((text) => messages.push(text));
    opened.socket.onClose((code, reason) => closes.push(`${code} ${reason}`));
    opened.socket.onError((error) => errors.push(error.message));
    ws.emit("open");
    expect(await opened.openedAt).toBeGreaterThanOrEqual(opened.invokedAt);
    ws.emit("message", Buffer.from('{"type":"session.created"}'));
    ws.emit("error", new Error("pin failed"));
    ws.emit("close", 1000, Buffer.from("bye"));
    session.emit("error", new Error("swallowed by the adapter"));
    opened.socket.send("hello");
    opened.socket.close();
    expect(messages).toEqual(['{"type":"session.created"}']);
    expect(errors).toEqual(["pin failed"]);
    expect(closes).toEqual(["1000 bye"]);
    expect(ws.sent).toEqual(["hello"]);
    expect(ws.closedWith).toBe(1000);
    expect(mocks.createRealtimeWebSocket.mock.calls[0]?.[1]).toEqual({ model: "voxtral-mini-4b-realtime" });
  });

  it("refuses a socket when the router changed since the run started", async () => {
    const ws = new FakeWs();
    const changed = { ...report, verified_facts: { ...report.verified_facts, code_digest: "e".repeat(64) } };
    let calls = 0;
    mocks.routerCreate.mockResolvedValue({ currentVerification: () => {
      calls += 1;
      if (calls > 1) {
        return changed;
      }
      return report;
    }, reverify: async () => report, close: async () => undefined });
    mocks.createRealtimeWebSocket.mockResolvedValue(Object.assign(new EventEmitter(), { socket: ws }));
    const connection = await connectTinfoil(settings);
    await expect(connection.open()).rejects.toMatchObject({ kind: "verification" });
    expect(ws.closedWith).toBe(1000);
  });

  it("classifies a socket that fails to open", async () => {
    mocks.routerCreate.mockResolvedValue({ currentVerification: () => report, reverify: async () => report, close: async () => undefined });
    mocks.createRealtimeWebSocket.mockRejectedValue(new mocks.AttestationError("certificate changed"));
    const connection = await connectTinfoil(settings);
    await expect(connection.open()).rejects.toMatchObject({ kind: "verification" });
  });

  it("pins an enclave to a repository and closes it", async () => {
    const close = vi.fn(async () => undefined);
    mocks.enclaveCreate.mockResolvedValue({ close });
    await verifyEnclavePin("router-0.tinfoil.sh", "tinfoilsh/confidential-model-router");
    expect(mocks.enclaveCreate).toHaveBeenCalledWith("router-0.tinfoil.sh", { kind: "repoPin", repo: "tinfoilsh/confidential-model-router" });
    expect(close).toHaveBeenCalled();
  });
});
