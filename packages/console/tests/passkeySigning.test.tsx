import { createHash } from "node:crypto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  keyDecisionMessage,
  pendingKeyReadMessage,
} from "@usewisp/embed-protocol/keyApproval";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyRequestSent } from "../src/apiKeyCreateForm.js";
import type { Outcome, WispOrganization } from "../src/managementAPI.js";
import { apiKey } from "./fixtures.js";
import { cliKeyFile } from "./keyFileHarness.js";
import {
  connectionOf,
  jsonAnswer,
  keyID,
  sentBodies,
  wispOrganizationID,
} from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";

afterEach(() => {
  cleanup();
  uninstallWebAuthn();
});

const userHandle = Buffer.from(wispOrganizationID).toString("base64url");
const pending: PendingKey = {
  keyID,
  name: "web backend",
  assistantIDs: null,
  createdByMember: "user_ada",
  createdAt: "2026-12-01T10:00:00.000Z",
  pendingUntil: "2026-12-02T10:00:00.000Z",
};
const secret = `wek_${keyID}_c2VjcmV0`;

function challengeOf(body: Record<string, unknown>): string {
  const passkey = body.passkey as { clientDataJSON: string };
  return JSON.parse(
    Buffer.from(passkey.clientDataJSON, "base64url").toString("utf8"),
  ).challenge;
}

function sha256(message: Uint8Array): string {
  return createHash("sha256").update(message).digest("base64url");
}

function keyService() {
  return vi.fn<typeof fetch>(async (url) => {
    if (new URL(String(url)).pathname === "/v1/pending-api-keys/read") {
      return jsonAnswer(200, pending);
    }
    return jsonAnswer(200, { ...pending, key: secret });
  });
}

function requestSent(
  inner: ReturnType<typeof keyService>,
  organization: Outcome<WispOrganization> = {
    kind: "ok",
    value: {
      organizationID: wispOrganizationID,
      name: "Acme",
      hasRecoveryKey: true,
      hasPasskeys: true,
    },
  },
) {
  const requested = {
    ...apiKey({ keyID, name: "web backend", state: "pending" }),
    state: "pending" as const,
    pendingUntil: pending.pendingUntil,
  };
  render(
    <KeyRequestSent
      requested={requested}
      connection={{
        ...connectionOf(inner),
        readOrganization: async () => organization,
      }}
      onDone={vi.fn()}
      onDecided={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Approve in the browser" }),
  );
  return within(
    screen.getByRole("generic", { name: "Approve in the browser" }),
  );
}

describe("signing Console actions with a passkey", () => {
  it("reads and approves a key with a passkey, whose challenge is the SHA-256 of each signed message", async () => {
    const webAuthn = installWebAuthn({ userHandle });
    const inner = keyService();
    const panel = requestSent(inner);
    expect(
      await panel.findByRole("radio", { name: "A passkey" }),
    ).toHaveProperty("checked", true);
    fireEvent.click(panel.getByRole("button", { name: "Read the request" }));
    expect(await panel.findByText("user_ada")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(secret)).toBeTruthy();
    expect(webAuthn.get).toHaveBeenCalledTimes(2);
    const [read, decision] = sentBodies(inner);
    for (const body of [read, decision]) {
      expect(body).not.toHaveProperty("signature");
      expect(body).toMatchObject({
        organizationID: wispOrganizationID,
        passkey: {
          credentialID: webAuthn.authenticator.credentialID,
          userHandle,
        },
      });
    }
    const readID = fromB64u(String(read?.requestID)) ?? new Uint8Array(0);
    expect(challengeOf(read ?? {})).toBe(
      sha256(
        pendingKeyReadMessage(
          wispOrganizationID,
          readID,
          Number(read?.timestamp),
          keyID,
        ),
      ),
    );
    const decisionID =
      fromB64u(String(decision?.requestID)) ?? new Uint8Array(0);
    expect(challengeOf(decision ?? {})).toBe(
      sha256(
        keyDecisionMessage(
          wispOrganizationID,
          decisionID,
          Number(decision?.timestamp),
          {
            keyID,
            decision: "approve",
            name: "web backend",
            assistantIDs: null,
          },
        ),
      ),
    );
  });

  it("chooses the key file first when the Organization has no passkey or cannot be read, and still offers a passkey", async () => {
    installWebAuthn({ userHandle });
    const none = requestSent(keyService(), {
      kind: "ok",
      value: { organizationID: wispOrganizationID, name: "Acme", hasRecoveryKey: true, hasPasskeys: false },
    });
    expect(await none.findByRole("radio", { name: "The enrollment key file" })).toHaveProperty("checked", true);
    expect(none.getByRole("radio", { name: "A passkey" })).toHaveProperty("checked", false);
    cleanup();
    const unread = requestSent(keyService(), { kind: "unknown" });
    expect(await unread.findByRole("radio", { name: "The enrollment key file" })).toHaveProperty("checked", true);
    fireEvent.change(unread.getByRole("textbox", { name: "Wisp Organization ID" }), { target: { value: wispOrganizationID } });
    fireEvent.click(unread.getByRole("radio", { name: "A passkey" }));
    expect(unread.getByRole("button", { name: "Read the request" })).toHaveProperty("disabled", false);
  });

  it("explains a cancelled passkey prompt and sends nothing", async () => {
    installWebAuthn({ refuse: true });
    const inner = keyService();
    const panel = requestSent(inner);
    fireEvent.click(
      await panel.findByRole("button", { name: "Read the request" }),
    );
    expect((await panel.findByRole("alert")).textContent).toMatch(
      /did not give a passkey/,
    );
    expect(inner).not.toHaveBeenCalled();
  });

  it("still signs with the key file when chosen", async () => {
    installWebAuthn({ userHandle });
    const inner = keyService();
    const panel = requestSent(inner);
    fireEvent.click(
      await panel.findByRole("radio", { name: "The enrollment key file" }),
    );
    const key = cliKeyFile();
    fireEvent.change(panel.getByLabelText("Enrollment key file"), {
      target: { files: [key.file] },
    });
    await panel.findByText(/Key fingerprint/);
    fireEvent.click(panel.getByRole("button", { name: "Read the request" }));
    expect(await panel.findByText("user_ada")).toBeTruthy();
    expect(sentBodies(inner)[0]).toHaveProperty("signature");
    expect(sentBodies(inner)[0]).not.toHaveProperty("passkey");
  });
});
