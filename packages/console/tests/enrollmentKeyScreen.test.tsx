import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  enrollmentRotationMessage,
  enrollmentRotationRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnrollmentKeyScreen } from "../src/enrollmentKeyScreen.js";
import {
  captureDownloads,
  cliKeyFile,
  downloadAll,
  expectNoPrivateKey,
  fillSigner,
  publicKeyOfPEM,
} from "./keyFileHarness.js";
import type { Downloads, KeyFile } from "./keyFileHarness.js";
import {
  answering,
  connectionOf,
  sentBodies,
  verifies,
  wispOrganizationID,
} from "./signedFakes.js";
import type { InnerFetch } from "./signedFakes.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function formOf(inner: InnerFetch, name: string) {
  render(<EnrollmentKeyScreen connection={connectionOf(inner)} />);
  if (name === "Replace the enrollment key") {
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
  }
  if (name === "Set the recovery key") {
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  }
  return within(screen.getByRole("region", { name }));
}

function sentRotation(inner: InnerFetch, signer: KeyFile) {
  const sent = enrollmentRotationRequestSchema.parse(sentBodies(inner)[0]);
  const valid = verifies(
    enrollmentRotationMessage(
      wispOrganizationID,
      fromB64u(sent.requestID) ?? new Uint8Array(0),
      sent.timestamp,
      sent,
    ),
    signer.publicKey,
    sent.signature,
  );
  return { sent, valid };
}

async function saveAndSend(
  form: ReturnType<typeof within>,
  inner: InnerFetch,
  fileNames: string[],
  confirmation: string,
  action: string,
) {
  const send = form.getByRole("button", { name: action });
  expect(send).toHaveProperty("disabled", true);
  expect(form.getByLabelText(confirmation)).toHaveProperty("disabled", true);
  await downloadAll(form, fileNames);
  fireEvent.click(form.getByLabelText(confirmation));
  expect(inner).not.toHaveBeenCalled();
  fireEvent.click(send);
}

async function downloaded(downloads: Downloads, fileName: string) {
  return (await downloads.texts.get(fileName)) ?? "";
}

describe("setting the recovery key in the browser", () => {
  it("offers no recovery key form when the Organization already has a recovery key", async () => {
    const readOrganization = vi.fn(async () => ({
      kind: "ok" as const,
      value: {
        organizationID: wispOrganizationID,
        name: "Acme",
        hasRecoveryKey: true,
        hasPasskeys: false, monthlyTokenLimit: 50_000_000, selfService: false, passkeyOwned: false, limitRequestedAt: null,
      },
    }));
    render(
      <EnrollmentKeyScreen
        connection={{ ...connectionOf(answering(204)), readOrganization }}
      />,
    );
    const recovery = within(
      screen.getByRole("region", { name: "Recovery key" }),
    );
    expect(await recovery.findByText("Set")).toBeTruthy();
    expect(recovery.queryByRole("button")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Set the recovery key" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(
      screen.getByRole("region", { name: "Replace the enrollment key" }),
    ).toBeTruthy();
  });

  it("signs with the enrollment key, after the new recovery key is downloaded", async () => {
    const downloads = captureDownloads();
    const inner = answering(204);
    const form = formOf(inner, "Set the recovery key");
    const enrollment = cliKeyFile();
    expect(
      form.getByRole("button", { name: "Generate a recovery key" }),
    ).toHaveProperty("disabled", true);
    await fillSigner(
      form,
      "Enrollment key file",
      enrollment.file,
      wispOrganizationID,
    );
    fireEvent.click(
      form.getByRole("button", { name: "Generate a recovery key" }),
    );
    await form.findByRole("button", { name: "Download recovery-key.pem" });
    await saveAndSend(
      form,
      inner,
      ["recovery-key.pem"],
      "I saved recovery-key.pem",
      "Set the recovery key",
    );
    expect(await form.findByText(/The recovery key is set/)).toBeTruthy();
    const recoveryPEM = await downloaded(downloads, "recovery-key.pem");
    const { sent, valid } = sentRotation(inner, enrollment);
    expect(sent).toMatchObject({
      signer: "enrollment",
      enrollmentPublicKey: enrollment.publicKey,
      recoveryPublicKey: publicKeyOfPEM(recoveryPEM),
      revokeAllKeys: false,
    });
    expect(valid).toBe(true);
    expectNoPrivateKey(inner, [enrollment.pem, recoveryPEM]);
  });

  it("explains recoveryKeyLocked", async () => {
    captureDownloads();
    const inner = answering(403, { error: "recoveryKeyLocked" });
    const form = formOf(inner, "Set the recovery key");
    await fillSigner(
      form,
      "Enrollment key file",
      cliKeyFile().file,
      wispOrganizationID,
    );
    fireEvent.click(
      form.getByRole("button", { name: "Generate a recovery key" }),
    );
    await form.findByRole("button", { name: "Download recovery-key.pem" });
    await saveAndSend(
      form,
      inner,
      ["recovery-key.pem"],
      "I saved recovery-key.pem",
      "Set the recovery key",
    );
    expect(
      await form.findByText(
        /A recovery key is already set. Only it can replace it/,
      ),
    ).toBeTruthy();
    expect(
      form.getByRole("button", { name: "Set the recovery key" }),
    ).toHaveProperty("disabled", true);
  });
});

describe("replacing the enrollment key in the browser", () => {
  it("signs with the current enrollment key after the new key is downloaded", async () => {
    const downloads = captureDownloads();
    const inner = answering(204);
    const form = formOf(inner, "Replace the enrollment key");
    const current = cliKeyFile();
    await fillSigner(
      form,
      "Current enrollment key file",
      current.file,
      wispOrganizationID,
    );
    fireEvent.click(form.getByRole("button", { name: "Generate the new key" }));
    await form.findByRole("button", { name: "Download enrollment-key.pem" });
    expect(
      form.queryByRole("button", { name: "Download recovery-key.pem" }),
    ).toBeNull();
    await saveAndSend(
      form,
      inner,
      ["enrollment-key.pem"],
      "I saved the new files",
      "Replace the enrollment key",
    );
    expect(
      await form.findByText(/old enrollment-key.pem is now useless/),
    ).toBeTruthy();
    const nextPEM = await downloaded(downloads, "enrollment-key.pem");
    const { sent, valid } = sentRotation(inner, current);
    expect(sent).toEqual({
      ...sent,
      signer: "enrollment",
      enrollmentPublicKey: publicKeyOfPEM(nextPEM),
      revokeAllKeys: false,
    });
    expect(sent.recoveryPublicKey).toBeUndefined();
    expect(valid).toBe(true);
    expectNoPrivateKey(inner, [current.pem, nextPEM]);
  });

  it("signs with the recovery key, revokes every key and sets a new recovery key", async () => {
    const downloads = captureDownloads();
    const inner = answering(204);
    const form = formOf(inner, "Replace the enrollment key");
    fireEvent.click(form.getByLabelText(/The recovery key/));
    expect(form.getByText(/also removes every\s+passkey/)).toBeTruthy();
    fireEvent.click(form.getByLabelText("Also revoke every API key"));
    fireEvent.click(form.getByLabelText("Also set a new recovery key"));
    const recovery = cliKeyFile("recovery-key.pem");
    await fillSigner(
      form,
      "Recovery key file",
      recovery.file,
      wispOrganizationID,
    );
    fireEvent.click(form.getByRole("button", { name: "Generate the new key" }));
    await form.findByRole("button", { name: "Download recovery-key.pem" });
    await saveAndSend(
      form,
      inner,
      ["enrollment-key.pem", "recovery-key.pem"],
      "I saved the new files",
      "Replace the enrollment key",
    );
    expect(
      (await form.findByText(/old recovery-key.pem is useless too/))
        .textContent,
    ).toMatch(/Every passkey is removed/);
    const nextPEM = await downloaded(downloads, "enrollment-key.pem");
    const nextRecoveryPEM = await downloaded(downloads, "recovery-key.pem");
    const { sent, valid } = sentRotation(inner, recovery);
    expect(sent).toMatchObject({
      signer: "recovery",
      enrollmentPublicKey: publicKeyOfPEM(nextPEM),
      recoveryPublicKey: publicKeyOfPEM(nextRecoveryPEM),
      revokeAllKeys: true,
    });
    expect(valid).toBe(true);
    expectNoPrivateKey(inner, [recovery.pem, nextPEM, nextRecoveryPEM]);
  });

  it("keeps the new key after a refusal so the change can be sent again", async () => {
    captureDownloads();
    const inner = answering(401, { error: "unauthenticated" });
    const form = formOf(inner, "Replace the enrollment key");
    fireEvent.click(form.getByLabelText(/The recovery key/));
    fireEvent.click(form.getByLabelText(/The current enrollment key/));
    await fillSigner(
      form,
      "Current enrollment key file",
      cliKeyFile().file,
      wispOrganizationID,
    );
    fireEvent.click(form.getByRole("button", { name: "Generate the new key" }));
    await form.findByRole("button", { name: "Download enrollment-key.pem" });
    await saveAndSend(
      form,
      inner,
      ["enrollment-key.pem"],
      "I saved the new files",
      "Replace the enrollment key",
    );
    expect(await form.findByText(/did not accept this key/)).toBeTruthy();
    expect(
      form.getByRole("button", { name: "Replace the enrollment key" }),
    ).toHaveProperty("disabled", false);
  });
});
