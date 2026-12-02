import { beforeEach, describe, expect, it } from "vitest";
import { answers, inner, organizationID, resetCLI, run, sent } from "./cliHarness.js";

beforeEach(resetCLI);

describe("embed-server passkeys and remove-passkey", () => {
  it("lists the passkeys with a signed read, escaping their names", async () => {
    answers["/v1/passkeys/read"] = {
      status: 200,
      body: { passkeys: [{ credentialID: "cred_A", name: "Mac\nBook", backedUp: true, createdAt: "2026-12-02T10:00:00.000Z", lastUsedAt: null }] },
    };
    const result = await run(["passkeys"]);
    expect(result).toMatchObject({ code: 0, stdout: "cred_A  Mac\\u{a}Book  synced  created 2026-12-02T10:00:00.000Z  last used never\n" });
    expect(sent("/v1/passkeys/read")).toMatchObject({ organizationID, signature: expect.any(String) });
  });

  it("removes a passkey after confirmation, and changes nothing without it", async () => {
    answers["/v1/passkey-removals"] = { status: 204 };
    expect(await run(["remove-passkey", "cred_A"], false)).toMatchObject({ code: 1, stderr: "Nothing changed.\n" });
    expect(inner).not.toHaveBeenCalled();
    expect(await run(["remove-passkey", "cred_A"])).toMatchObject({ code: 0, stderr: "The passkey is removed.\n" });
    expect(sent("/v1/passkey-removals")).toMatchObject({ credentialID: "cred_A" });
    answers["/v1/passkey-removals"] = { status: 404, body: { error: "passkeyNotFound" } };
    expect((await run(["remove-passkey", "cred_A"])).stderr).toContain("(passkeyNotFound)");
  });
});
