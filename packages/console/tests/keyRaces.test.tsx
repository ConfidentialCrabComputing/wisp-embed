import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateOrganization } from "../src/createOrganization.js";
import { EnrollmentKeyScreen } from "../src/enrollmentKeyScreen.js";
import type { EnrollmentSigner } from "../src/enrollmentKeys.js";
import { KeyFileInput } from "../src/keyFiles.js";
import { SaveKeys } from "../src/keySaving.js";
import { captureDownloads, cliKeyFile, fillSigner } from "./keyFileHarness.js";
import { answering, connectionOf, wispOrganizationID } from "./signedFakes.js";
import { deferred } from "./fixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function countGenerations() {
  return vi.spyOn(crypto.subtle, "generateKey");
}

describe("a second key generation while one runs", () => {
  it("is refused when Create an Organization is submitted twice", async () => {
    const generations = countGenerations();
    render(
      <CreateOrganization
        connection={connectionOf(answering(204))}
        onClose={vi.fn()}
      />,
    );
    const form = screen.getByRole("form", { name: "Create an Organization" });
    fireEvent.change(within(form).getByLabelText(/Organization name/), {
      target: { value: "Acme" },
    });
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByRole("region", { name: "Save your keys" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(generations).toHaveBeenCalledTimes(2);
  });

  it("is refused for the recovery key and for the new enrollment key", async () => {
    const generations = countGenerations();
    render(<EnrollmentKeyScreen connection={connectionOf(answering(204))} />);
    for (const [opener, region, label, action] of [
      [
        "Set up",
        "Set the recovery key",
        "Enrollment key file",
        "Generate a recovery key",
      ],
      [
        "Replace",
        "Replace the enrollment key",
        "Current enrollment key file",
        "Generate the new key",
      ],
    ] as const) {
      const open = screen.queryByRole("dialog");
      if (open) {
        fireEvent.keyDown(open, { key: "Escape" });
      }
      fireEvent.click(screen.getByRole("button", { name: opener }));
      const form = within(screen.getByRole("region", { name: region }));
      await fillSigner(form, label, cliKeyFile().file, wispOrganizationID);
      const button = form.getByRole("button", { name: action });
      fireEvent.click(button);
      fireEvent.click(button);
      await form.findByRole("button", { name: /^Download/ });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(generations).toHaveBeenCalledTimes(2);
  });
});

describe("the download confirmation", () => {
  it("belongs to one generation: a new generation needs new downloads", async () => {
    captureDownloads();
    const files = [{ fileName: "enrollment-key.pem", pem: "pem" }];
    const onSavedChange = vi.fn();
    const view = render(
      <SaveKeys
        generationID={1}
        files={files}
        confirmation="I saved it"
        saved={true}
        onSavedChange={onSavedChange}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Download enrollment-key.pem" }),
    );
    expect(screen.getByLabelText("I saved it")).toHaveProperty("checked", true);
    view.rerender(
      <SaveKeys
        generationID={2}
        files={files}
        confirmation="I saved it"
        saved={true}
        onSavedChange={onSavedChange}
      />,
    );
    const box = screen.getByLabelText("I saved it");
    expect(box).toHaveProperty("disabled", true);
    expect(box).toHaveProperty("checked", false);
    expect(
      screen.getByRole("button", { name: "Download enrollment-key.pem" }),
    ).toBeTruthy();
  });
});

function slowFile(name: string) {
  const text = deferred<string>();
  return { text, file: { name, text: () => text.promise } as unknown as File };
}

describe("choosing a key file", () => {
  it("keeps the last choice when an earlier file finishes reading later", async () => {
    const onSigner = vi.fn<(signer: EnrollmentSigner | undefined) => void>();
    render(<KeyFileInput label="Key" onSigner={onSigner} />);
    const first = slowFile("a.pem");
    const second = slowFile("b.pem");
    const keyA = cliKeyFile();
    const keyB = cliKeyFile();
    fireEvent.change(screen.getByLabelText("Key"), {
      target: { files: [first.file] },
    });
    fireEvent.change(screen.getByLabelText("Key"), {
      target: { files: [second.file] },
    });
    second.text.resolve(keyB.pem);
    await screen.findByText(/Key fingerprint/);
    first.text.resolve(keyA.pem);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const signers = onSigner.mock.calls
      .map(([signer]) => signer?.publicKey)
      .filter(Boolean);
    expect(signers).toEqual([keyB.publicKey]);
  });

  it("gives no signer after the control is gone", async () => {
    const onSigner = vi.fn<(signer: EnrollmentSigner | undefined) => void>();
    const view = render(<KeyFileInput label="Key" onSigner={onSigner} />);
    const pick = slowFile("a.pem");
    fireEvent.change(screen.getByLabelText("Key"), {
      target: { files: [pick.file] },
    });
    view.unmount();
    pick.text.resolve(cliKeyFile().pem);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onSigner.mock.calls.every(([signer]) => signer === undefined)).toBe(
      true,
    );
  });
});
