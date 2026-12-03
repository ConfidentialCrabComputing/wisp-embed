import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { APIKey, Outcome } from "../src/managementAPI.js";
import {
  approvalStillPending,
  approvalUnchecked,
  lostApprovedSecret,
} from "../src/signedMessages.js";
import { openApproval } from "./approvalHarness.js";
import { apiKey } from "./fixtures.js";
import { chooseKeyFile, cliKeyFile } from "./keyFileHarness.js";
import { keyID, sentPaths } from "./signedFakes.js";

afterEach(() => {
  cleanup();
});

function lostDecision() {
  return vi.fn<typeof fetch>(async () => {
    throw new TypeError("lost");
  });
}

async function approveWithLostAnswer(
  inner: ReturnType<typeof lostDecision>,
  listAPIKeys?: () => Promise<Outcome<APIKey[]>>,
) {
  const { dialog } = await openApproval(inner, { listAPIKeys });
  await chooseKeyFile(dialog, "Enrollment key file", cliKeyFile().file);
  fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
  return { dialog };
}

function listing(state: "active" | "pending") {
  return vi.fn(async () => ({
    kind: "ok" as const,
    value: [apiKey({ keyID, state, pendingUntil: null })],
  }));
}

describe("an approval whose answer is lost", () => {
  it("says the secret is lost when the key is now active, and closes the dialog", async () => {
    const list = listing("active");
    await approveWithLostAnswer(lostDecision(), list);
    expect(await screen.findByText(lostApprovedSecret)).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the decision open when the key still waits, so it can be approved again", async () => {
    const inner = lostDecision();
    const { dialog } = await approveWithLostAnswer(inner, listing("pending"));
    expect(await dialog.findByText(approvalStillPending)).toBeTruthy();
    expect(sentPaths(inner)).toEqual(["/v1/pending-api-keys/decision"]);
    expect(dialog.getByRole("button", { name: "Approve" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("says the key could not be checked when the list cannot be read", async () => {
    const { dialog } = await approveWithLostAnswer(lostDecision());
    expect(await dialog.findByText(approvalUnchecked)).toBeTruthy();
  });
});
