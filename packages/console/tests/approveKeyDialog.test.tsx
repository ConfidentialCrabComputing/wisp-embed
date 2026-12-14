import { cleanup, fireEvent, screen } from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  keyDecisionMessage,
  keyDecisionRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  approved,
  decisionService,
  openApproval,
  secret,
} from "./approvalHarness.js";
import {
  chooseKeyFile,
  cliKeyFile,
  expectNoPrivateKey,
} from "./keyFileHarness.js";
import {
  jsonAnswer,
  keyID,
  sentBodies,
  sentPaths,
  verifies,
  wispOrganizationID,
} from "./signedFakes.js";

afterEach(() => {
  cleanup();
});

describe("approving a key from its row", () => {
  it("signs the decision over the listed key and shows the secret once, hidden until revealed", async () => {
    const inner = decisionService(approved);
    const { dialog, lists } = await openApproval(inner);
    expect(dialog.getByText(keyID)).toBeTruthy();
    expect(dialog.getByText("All Assistants")).toBeTruthy();
    expect(dialog.getByText("user_ada")).toBeTruthy();
    const approve = dialog.getByRole("button", { name: "Approve" });
    expect(approve).toHaveProperty("disabled", true);
    const key = cliKeyFile();
    await chooseKeyFile(dialog, "Enrollment key file", key.file);
    fireEvent.click(approve);
    const reveal = await dialog.findByRole("button", {
      name: "Click to reveal",
    });
    const done = dialog.getByRole("button", { name: "Done" });
    expect(done).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("dialog").parentElement as HTMLElement);
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(reveal);
    expect(done).toHaveProperty("disabled", false);
    expect(dialog.getByText(secret)).toBeTruthy();
    expect(dialog.getAllByRole("button", { name: "Copy" })).toHaveLength(1);
    expect(sentPaths(inner)).toEqual(["/v1/pending-api-keys/decision"]);
    const sent = keyDecisionRequestSchema.options[0].parse(
      sentBodies(inner)[0],
    );
    expect(sent).toMatchObject({
      organizationID: wispOrganizationID,
      keyID,
      decision: "approve",
      name: "web backend",
      assistantIDs: null,
    });
    expect(
      verifies(
        keyDecisionMessage(
          wispOrganizationID,
          fromB64u(sent.requestID) ?? new Uint8Array(0),
          sent.timestamp,
          sent,
        ),
        key.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expectNoPrivateKey(inner, [key.pem]);
    await vi.waitFor(() => expect(lists()).toBe(2));
    fireEvent.click(dialog.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("rejects with a signed reject, closes and reloads the list", async () => {
    const inner = decisionService(() => jsonAnswer(204));
    const { dialog, lists } = await openApproval(inner);
    await chooseKeyFile(dialog, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
    expect(
      await screen.findByText("The request for web backend is rejected."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      keyDecisionRequestSchema.options[0].parse(sentBodies(inner)[0]).decision,
    ).toBe("reject");
    await vi.waitFor(() => expect(lists()).toBe(2));
  });

  it("explains a request that changed or is gone, and keeps the dialog open", async () => {
    const changed = await openApproval(
      decisionService(() => jsonAnswer(409, { error: "pendingKeyChanged" })),
    );
    await chooseKeyFile(
      changed.dialog,
      "Enrollment key file",
      cliKeyFile().file,
    );
    fireEvent.click(changed.dialog.getByRole("button", { name: "Approve" }));
    expect(await changed.dialog.findByText(/request changed/)).toBeTruthy();
    fireEvent.click(changed.dialog.getByRole("button", { name: "Reject" }));
    expect(await changed.dialog.findByText(/request changed/)).toBeTruthy();
    cleanup();
    const gone = await openApproval(
      decisionService(() => jsonAnswer(404, { error: "apiKeyNotFound" })),
    );
    await chooseKeyFile(gone.dialog, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(gone.dialog.getByRole("button", { name: "Approve" }));
    expect(await gone.dialog.findByText(/does not exist anymore/)).toBeTruthy();
    fireEvent.click(gone.dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for the Organization ID when the Organization cannot be read", async () => {
    for (const organization of [
      { kind: "unknown" as const },
      "none" as const,
    ]) {
      const inner = decisionService(approved);
      const { dialog } = await openApproval(inner, { organization });
      expect(
        dialog.getByRole("textbox", { name: "Wisp Organization ID" }),
      ).toBeTruthy();
      await chooseKeyFile(dialog, "Enrollment key file", cliKeyFile().file);
      expect(dialog.getByRole("button", { name: "Approve" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(inner).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("closes on Escape and on the backdrop", async () => {
    await openApproval(decisionService(approved));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Approve web backend" }),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("dialog").parentElement ?? document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
