import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  passkeyRegistrationMessage,
  passkeyRegistrationRequestSchema,
  passkeyRemovalMessage,
} from "@usewisp/embed-protocol/passkeys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasskeysPanel } from "../src/passkeysPanel.js";
import {
  cliKeyFile,
  expectNoPrivateKey,
  fillSigner,
} from "./keyFileHarness.js";
import {
  connectionOf,
  jsonAnswer,
  sentBodies,
  sentPaths,
  verifies,
  wispOrganizationID,
} from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";

afterEach(() => {
  cleanup();
  uninstallWebAuthn();
});

describe("the passkeys of an Organization", () => {
  it("adds a passkey with the key file, then removes it", async () => {
    const webAuthn = installWebAuthn();
    const listed = [
      {
        credentialID: "cred_Old",
        name: "Old phone",
        backedUp: true,
        createdAt: "2026-12-01T10:00:00.000Z",
        lastUsedAt: null,
      },
    ];
    const inner = vi.fn<typeof fetch>(async (url) => {
      if (new URL(String(url)).pathname === "/v1/passkeys") {
        return jsonAnswer(201, {
          credentialID: webAuthn.authenticator.credentialID,
        });
      }
      return jsonAnswer(204);
    });
    const listPasskeys = vi.fn(async () => ({
      kind: "ok" as const,
      value: listed,
    }));
    render(
      <PasskeysPanel connection={{ ...connectionOf(inner), listPasskeys }} />,
    );
    const row = within(screen.getByRole("region", { name: "Passkeys" }));
    expect(await row.findByText("1 registered")).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: "Manage" }));
    const panel = within(
      screen.getByRole("dialog", { name: "Manage passkeys" }),
    );
    expect(panel.getByText("Old phone")).toBeTruthy();
    expect(panel.getByText("Synced")).toBeTruthy();
    expect(panel.queryByRole("radio", { name: "A passkey" })).toBeNull();
    const key = cliKeyFile();
    await fillSigner(
      panel,
      "Enrollment key file",
      key.file,
      wispOrganizationID,
    );
    fireEvent.change(panel.getByLabelText("Passkey name"), {
      target: { value: "MacBook" },
    });
    const later = Date.now() + 400_000;
    const create = webAuthn.create.getMockImplementation();
    webAuthn.create.mockImplementationOnce(
      async (request: CredentialCreationOptions) => {
        vi.setSystemTime(later);
        return create?.(request) ?? {};
      },
    );
    fireEvent.click(panel.getByRole("button", { name: "Add a passkey" }));
    expect(await panel.findByText("Added the passkey MacBook.")).toBeTruthy();
    vi.useRealTimers();
    const created = webAuthn.create.mock
      .calls[0]?.[0] as CredentialCreationOptions;
    expect(
      Buffer.from(created.publicKey?.user.id as Uint8Array).toString("utf8"),
    ).toBe(wispOrganizationID);
    expect(created.publicKey?.user.name).not.toContain("Acme");
    expect(
      created.publicKey?.excludeCredentials?.map((excluded) =>
        Buffer.from(excluded.id as Uint8Array).toString("base64url"),
      ),
    ).toEqual(["cred_Old"]);
    expect(created.publicKey?.authenticatorSelection).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    const sent = passkeyRegistrationRequestSchema.parse(sentBodies(inner)[0]);
    expect(sent.timestamp).toBeGreaterThanOrEqual(Math.floor(later / 1000));
    expect(
      Buffer.from(created.publicKey?.challenge as Uint8Array).toString(
        "base64url",
      ),
    ).toBe(sent.requestID);
    expect(sent).toMatchObject({
      name: "MacBook",
      credentialID: webAuthn.authenticator.credentialID,
      transports: ["internal"],
    });
    const requestID = fromB64u(sent.requestID) ?? new Uint8Array(0);
    expect(
      verifies(
        passkeyRegistrationMessage(
          wispOrganizationID,
          requestID,
          sent.timestamp,
          sent,
        ),
        key.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    fireEvent.click(panel.getByRole("button", { name: "Remove Old phone" }));
    expect(
      await panel.findByText("Removed the passkey Old phone."),
    ).toBeTruthy();
    expect(sentPaths(inner)).toEqual(["/v1/passkeys", "/v1/passkey-removals"]);
    const removal = sentBodies(inner)[1] ?? {};
    const removalID = fromB64u(String(removal.requestID)) ?? new Uint8Array(0);
    expect(
      verifies(
        passkeyRemovalMessage(
          wispOrganizationID,
          removalID,
          Number(removal.timestamp),
          "cred_Old",
        ),
        key.publicKey,
        String(removal.signature),
      ),
    ).toBe(true);
    expect(listPasskeys).toHaveBeenCalledTimes(4);
    expectNoPrivateKey(inner, [key.pem]);
  });

  it("makes no passkey when the list cannot be read just before", async () => {
    const webAuthn = installWebAuthn();
    const inner = vi.fn<typeof fetch>(async () => jsonAnswer(201, {}));
    const listPasskeys = vi
      .fn()
      .mockResolvedValueOnce({ kind: "ok", value: [] })
      .mockResolvedValue({ kind: "unknown" });
    render(
      <PasskeysPanel connection={{ ...connectionOf(inner), listPasskeys }} />,
    );
    const row = within(screen.getByRole("region", { name: "Passkeys" }));
    expect(await row.findByText("0 registered")).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: "Manage" }));
    const panel = within(
      screen.getByRole("dialog", { name: "Manage passkeys" }),
    );
    expect(panel.getByText("No passkey yet.")).toBeTruthy();
    await fillSigner(
      panel,
      "Enrollment key file",
      cliKeyFile().file,
      wispOrganizationID,
    );
    fireEvent.change(panel.getByLabelText("Passkey name"), {
      target: { value: "Key" },
    });
    fireEvent.click(panel.getByRole("button", { name: "Add a passkey" }));
    expect((await panel.findByRole("alert")).textContent).toMatch(
      /could not be listed/,
    );
    expect(webAuthn.create).not.toHaveBeenCalled();
    expect(inner).not.toHaveBeenCalled();
  });

  it("explains a refused registration", async () => {
    installWebAuthn();
    const inner = vi.fn<typeof fetch>(async () =>
      jsonAnswer(409, { error: "tooManyPasskeys" }),
    );
    render(
      <PasskeysPanel
        connection={{
          ...connectionOf(inner),
          listPasskeys: async () => ({ kind: "ok", value: [] }),
        }}
      />,
    );
    const row = within(screen.getByRole("region", { name: "Passkeys" }));
    expect(await row.findByText("0 registered")).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: "Manage" }));
    const panel = within(
      screen.getByRole("dialog", { name: "Manage passkeys" }),
    );
    expect(panel.getByText("No passkey yet.")).toBeTruthy();
    await fillSigner(
      panel,
      "Enrollment key file",
      cliKeyFile().file,
      wispOrganizationID,
    );
    fireEvent.change(panel.getByLabelText("Passkey name"), {
      target: { value: "Key" },
    });
    fireEvent.click(panel.getByRole("button", { name: "Add a passkey" }));
    expect((await panel.findByRole("alert")).textContent).toMatch(
      /has 10 passkeys/,
    );
  });
});
