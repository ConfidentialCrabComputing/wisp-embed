import { createHash } from "node:crypto";
import { cleanup, fireEvent } from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { keyDecisionMessage } from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  approved,
  decisionService,
  openApproval,
  organizationOf,
  secret,
} from "./approvalHarness.js";
import { chooseKeyFile, cliKeyFile } from "./keyFileHarness.js";
import { keyID, sentBodies, wispOrganizationID } from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";

type Dialog = Awaited<ReturnType<typeof openApproval>>["dialog"];

afterEach(() => {
  cleanup();
  uninstallWebAuthn();
});

const userHandle = Buffer.from(wispOrganizationID).toString("base64url");
function challengeOf(body: Record<string, unknown>): string {
  const passkey = body.passkey as { clientDataJSON: string };
  return JSON.parse(
    Buffer.from(passkey.clientDataJSON, "base64url").toString("utf8"),
  ).challenge;
}

function sha256(message: Uint8Array): string {
  return createHash("sha256").update(message).digest("base64url");
}

function checked(dialog: Dialog, name: string): string | null {
  return dialog.getByRole("radio", { name }).getAttribute("aria-checked");
}

describe("signing Console actions with a passkey", () => {
  it("approves a key with one passkey prompt, whose challenge is the SHA-256 of the signed decision", async () => {
    const webAuthn = installWebAuthn({ userHandle });
    const inner = decisionService(approved);
    const { dialog } = await openApproval(inner, {
      organization: organizationOf(true),
    });
    await vi.waitFor(() => expect(checked(dialog, "A passkey")).toBe("true"));
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    fireEvent.click(
      await dialog.findByRole("button", { name: "Click to reveal" }),
    );
    expect(dialog.getByText(secret)).toBeTruthy();
    expect(webAuthn.get).toHaveBeenCalledTimes(1);
    const decision = sentBodies(inner)[0] ?? {};
    expect(decision).not.toHaveProperty("signature");
    expect(decision).toMatchObject({
      organizationID: wispOrganizationID,
      passkey: {
        credentialID: webAuthn.authenticator.credentialID,
        userHandle,
      },
    });
    const decisionID =
      fromB64u(String(decision.requestID)) ?? new Uint8Array(0);
    expect(challengeOf(decision)).toBe(
      sha256(
        keyDecisionMessage(
          wispOrganizationID,
          decisionID,
          Number(decision.timestamp),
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

  it("chooses the key file first when the Organization has no passkey, and still offers a passkey", async () => {
    installWebAuthn({ userHandle });
    const { dialog } = await openApproval(decisionService(approved), {
      organization: organizationOf(false),
    });
    expect(checked(dialog, "The enrollment key file")).toBe("true");
    expect(checked(dialog, "A passkey")).toBe("false");
    fireEvent.click(dialog.getByRole("radio", { name: "A passkey" }));
    await vi.waitFor(() =>
      expect(dialog.getByRole("button", { name: "Approve" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it("explains a cancelled passkey prompt and sends nothing", async () => {
    installWebAuthn({ refuse: true });
    const inner = decisionService(approved);
    const { dialog } = await openApproval(inner, {
      organization: organizationOf(true),
    });
    await vi.waitFor(() => expect(checked(dialog, "A passkey")).toBe("true"));
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    expect((await dialog.findByRole("alert")).textContent).toMatch(
      /did not give a passkey/,
    );
    expect(inner).not.toHaveBeenCalled();
  });

  it("still signs with the key file when chosen", async () => {
    installWebAuthn({ userHandle });
    const inner = decisionService(approved);
    const { dialog } = await openApproval(inner, {
      organization: organizationOf(true),
    });
    await vi.waitFor(() => expect(checked(dialog, "A passkey")).toBe("true"));
    fireEvent.click(
      dialog.getByRole("radio", { name: "The enrollment key file" }),
    );
    await chooseKeyFile(dialog, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await dialog.findByRole("button", { name: "Click to reveal" });
    expect(sentBodies(inner)[0]).toHaveProperty("signature");
    expect(sentBodies(inner)[0]).not.toHaveProperty("passkey");
  });
});
