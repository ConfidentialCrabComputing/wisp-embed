import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from "node:crypto";
import { fireEvent, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { InnerFetch } from "./signedFakes.js";
import { sentBodies } from "./signedFakes.js";

type Scope = ReturnType<typeof within>;

export interface KeyFile {
  pem: string;
  publicKey: string;
  file: File;
}

export function cliKeyFile(fileName = "enrollment-key.pem"): KeyFile {
  const pem = generateKeyPairSync("ed25519")
    .privateKey.export({ format: "pem", type: "pkcs8" })
    .toString();
  return { pem, publicKey: publicKeyOfPEM(pem), file: new File([pem], fileName) };
}

export function publicKeyOfPEM(pem: string): string {
  return String(
    createPublicKey(createPrivateKey(pem)).export({ format: "jwk" }).x,
  );
}

export interface Downloads {
  texts: Map<string, Promise<string>>;
  revoked: () => number;
}

export function captureDownloads(): Downloads {
  const texts = new Map<string, Promise<string>>();
  const blobs = new Map<string, Blob>();
  let revoked = 0;
  let next = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    next += 1;
    const url = `blob:test/${next}`;
    blobs.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn(() => {
    revoked += 1;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const blob = blobs.get(this.href);
    if (blob) {
      texts.set(this.download, blob.text());
    }
  });
  return { texts, revoked: () => revoked };
}

export async function chooseKeyFile(
  scope: Scope,
  label: string,
  file: File,
): Promise<void> {
  fireEvent.change(scope.getByLabelText(label), { target: { files: [file] } });
  await scope.findByText(/Key fingerprint/);
}

export async function fillSigner(
  scope: Scope,
  label: string,
  file: File,
  organizationID: string,
): Promise<void> {
  fireEvent.change(scope.getByLabelText("Wisp Organization ID"), {
    target: { value: organizationID },
  });
  await chooseKeyFile(scope, label, file);
}

export async function downloadAll(scope: Scope, fileNames: string[]) {
  for (const fileName of fileNames) {
    fireEvent.click(
      scope.getByRole("button", { name: `Download ${fileName}` }),
    );
  }
  await waitFor(() => undefined);
}

function bodyLines(pem: string): string[] {
  return pem.split("\n").filter((line) => line && !line.startsWith("-----"));
}

export function expectNoPrivateKey(inner: InnerFetch, pems: string[]): void {
  const page = document.body.innerHTML;
  const sent = JSON.stringify(sentBodies(inner));
  expect(page).not.toMatch(/PRIVATE KEY/);
  expect(sent).not.toMatch(/PRIVATE KEY/);
  for (const line of pems.flatMap(bodyLines)) {
    expect(page).not.toContain(line);
    expect(sent).not.toContain(line);
  }
}
