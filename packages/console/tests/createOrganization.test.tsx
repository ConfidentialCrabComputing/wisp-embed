import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { organizationRequestSchema } from "@usewisp/embed-protocol/onboarding";
import {
  passkeyRegistrationMessage,
  passkeyRegistrationRequestSchema,
} from "@usewisp/embed-protocol/passkeys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateOrganization } from "../src/createOrganization.js";
import { fingerprintOfPublicKey } from "../src/enrollmentKeys.js";
import {
  captureDownloads,
  downloadAll,
  expectNoPrivateKey,
  publicKeyOfPEM,
} from "./keyFileHarness.js";
import {
  connectionOf,
  jsonAnswer,
  keyID,
  sentBodies,
  sentPaths,
  verifies,
  wispOrganizationID,
} from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";
import type { InnerFetch } from "./signedFakes.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  uninstallWebAuthn();
});

const files = ["enrollment-key.pem", "recovery-key.pem"];

async function generateFor(inner: InnerFetch) {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(
    <CreateOrganization
      connection={connectionOf(inner)}
      onClose={onClose}
      onCreated={onCreated}
    />,
  );
  const form = within(
    screen.getByRole("form", { name: "Create an Organization" }),
  );
  fireEvent.click(form.getByRole("button", { name: "Generate keys" }));
  expect(
    await form.findByText("Write the name of your company or product."),
  ).toBeTruthy();
  fireEvent.change(form.getByLabelText(/Organization name/), {
    target: { value: " Acme " },
  });
  fireEvent.click(form.getByRole("button", { name: "Generate keys" }));
  const step = within(
    await screen.findByRole("region", { name: "Save your keys" }),
  );
  return { onClose, onCreated, step };
}

describe("creating an Organization in the browser", () => {
  it("sends nothing before both files are downloaded and the box is ticked, then shows the API key once", async () => {
    const downloads = captureDownloads();
    const inner = vi.fn<typeof fetch>(async () =>
      jsonAnswer(201, { organizationID: wispOrganizationID, keyID }),
    );
    const { onClose, step } = await generateFor(inner);
    const send = step.getByRole("button", { name: "Send the request" });
    const saved = step.getByLabelText("I saved both files");
    expect(send).toHaveProperty("disabled", true);
    expect(saved).toHaveProperty("disabled", true);
    await downloadAll(step, ["enrollment-key.pem"]);
    expect(saved).toHaveProperty("disabled", true);
    await downloadAll(step, ["recovery-key.pem"]);
    expect(saved).toHaveProperty("disabled", false);
    expect(send).toHaveProperty("disabled", true);
    fireEvent.click(saved);
    expect(inner).not.toHaveBeenCalled();
    expect(downloads.revoked()).toBe(2);
    fireEvent.click(send);
    const passkeyStep = within(
      await screen.findByRole("region", { name: "Add a passkey" }),
    );
    fireEvent.click(passkeyStep.getByRole("button", { name: "Skip" }));
    const result = within(
      await screen.findByRole("region", { name: "Organization requested" }),
    );
    const sent = organizationRequestSchema.parse(sentBodies(inner)[0]);
    expect(sent.name).toBe("Acme");
    const enrollmentPEM = (await downloads.texts.get(files[0] ?? "")) ?? "";
    const recoveryPEM = (await downloads.texts.get(files[1] ?? "")) ?? "";
    expect(publicKeyOfPEM(enrollmentPEM)).toBe(sent.enrollmentPublicKey);
    expect(publicKeyOfPEM(recoveryPEM)).toBe(sent.recoveryPublicKey);
    const apiKey = `wek_${keyID}_${sent.apiKeySecret}`;
    expect(result.getByText(wispOrganizationID)).toBeTruthy();
    expect(
      result.getByText(await fingerprintOfPublicKey(sent.enrollmentPublicKey)),
    ).toBeTruthy();
    expect(result.getByText(apiKey)).toBeTruthy();
    expectNoPrivateKey(inner, [enrollmentPEM, recoveryPEM]);
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    expect(result.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(result.getByRole("button", { name: "Click to reveal" }));
    fireEvent.click(result.getByRole("button", { name: "Copy" }));
    expect(await result.findByText("Copied")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(apiKey);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(result.getByRole("button", { name: "Continue" }));
    expect(document.body.textContent).not.toContain(apiKey);
    expect(onClose).toHaveBeenCalled();
  });

  it("adds an optional passkey signed by the enrollment key it just made", async () => {
    const downloads = captureDownloads();
    const webAuthn = installWebAuthn();
    const inner = vi.fn<typeof fetch>(async (url) => {
      if (new URL(String(url)).pathname === "/v1/passkeys") {
        return jsonAnswer(201, {
          credentialID: webAuthn.authenticator.credentialID,
        });
      }
      return jsonAnswer(201, { organizationID: wispOrganizationID, keyID });
    });
    const { onClose, onCreated, step } = await generateFor(inner);
    await downloadAll(step, files);
    fireEvent.click(step.getByLabelText("I saved both files"));
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    const passkeyStep = within(
      await screen.findByRole("region", { name: "Add a passkey" }),
    );
    const add = passkeyStep.getByRole("button", { name: "Add a passkey" });
    expect(add).toHaveProperty("disabled", true);
    fireEvent.change(passkeyStep.getByLabelText("Passkey name"), {
      target: { value: "MacBook" },
    });
    fireEvent.click(add);
    const result = within(
      await screen.findByRole("region", { name: "Organization requested" }),
    );
    fireEvent.click(result.getByRole("button", { name: "Click to reveal" }));
    fireEvent.click(result.getByRole("button", { name: "Continue" }));
    expect(onClose).toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith({
      organizationID: wispOrganizationID,
      name: "Acme",
      passkey: true,
      linked: false,
    });
    expect(sentPaths(inner)).toEqual([
      "/v1/organization-requests",
      "/v1/passkeys",
    ]);
    const requested = organizationRequestSchema.parse(sentBodies(inner)[0]);
    const sent = passkeyRegistrationRequestSchema.parse(sentBodies(inner)[1]);
    expect(sent).toMatchObject({
      organizationID: wispOrganizationID,
      name: "MacBook",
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
        requested.enrollmentPublicKey,
        sent.signature,
      ),
    ).toBe(true);
    const enrollmentPEM = (await downloads.texts.get(files[0] ?? "")) ?? "";
    expectNoPrivateKey(inner, [enrollmentPEM]);
  });

  it("resends the same keys and secret on Try again after a lost answer", async () => {
    captureDownloads();
    let calls = 0;
    const inner = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("lost");
      }
      return jsonAnswer(200, { organizationID: wispOrganizationID, keyID });
    });
    const { step } = await generateFor(inner);
    await downloadAll(step, files);
    fireEvent.click(step.getByLabelText("I saved both files"));
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    expect(await step.findByText(/could not confirm the result/)).toBeTruthy();
    fireEvent.click(step.getByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "Add a passkey" });
    const [first, second] = sentBodies(inner).map((body) =>
      organizationRequestSchema.parse(body),
    );
    const kept = [
      "name",
      "enrollmentPublicKey",
      "recoveryPublicKey",
      "apiKeySecret",
    ] as const;
    for (const field of kept) {
      expect(second?.[field]).toBe(first?.[field]);
    }
    expect(second?.requestID).not.toBe(first?.requestID);
  });

  it("explains a refusal and closes on Back", async () => {
    captureDownloads();
    const inner = vi.fn<typeof fetch>(async () =>
      jsonAnswer(429, { error: "tooManyOrganizationRequests" }),
    );
    const { onClose, step } = await generateFor(inner);
    await downloadAll(step, files);
    fireEvent.click(step.getByLabelText("I saved both files"));
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    expect(
      await step.findByText(/Too many Organization requests/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onClose).toHaveBeenCalled();
  });
});
