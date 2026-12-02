import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApproveInBrowser } from "../src/approveInBrowser.js";
import type { APIKey, Outcome } from "../src/managementAPI.js";
import {
  approvalStillPending,
  approvalUnchecked,
  lostApprovedSecret,
} from "../src/signedMessages.js";
import { apiKey } from "./fixtures.js";
import { cliKeyFile, fillSigner } from "./keyFileHarness.js";
import {
  connectionOf,
  jsonAnswer,
  keyID,
  sentPaths,
  wispOrganizationID,
} from "./signedFakes.js";

afterEach(() => {
  cleanup();
});

const pending: PendingKey = {
  keyID,
  name: "web backend",
  assistantIDs: null,
  createdByMember: "user_ada",
  createdAt: "2026-12-01T10:00:00.000Z",
  pendingUntil: "2026-12-02T10:00:00.000Z",
};

function lostDecision() {
  return vi.fn<typeof fetch>(async (url) => {
    if (new URL(String(url)).pathname === "/v1/pending-api-keys/read") {
      return jsonAnswer(200, pending);
    }
    return jsonAnswer(200, { keyID });
  });
}

async function approveWithLostAnswer(
  inner: ReturnType<typeof lostDecision>,
  listAPIKeys?: () => Promise<Outcome<APIKey[]>>,
) {
  const onDecided = vi.fn();
  render(
    <ApproveInBrowser
      connection={{ ...connectionOf(inner), listAPIKeys }}
      keyID={keyID}
      onApproved={vi.fn()}
      onDecided={onDecided}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Approve in the browser" }),
  );
  const panel = within(
    screen.getByRole("generic", { name: "Approve in the browser" }),
  );
  await fillSigner(
    panel,
    "Enrollment key file",
    cliKeyFile().file,
    wispOrganizationID,
  );
  fireEvent.click(panel.getByRole("button", { name: "Read the request" }));
  fireEvent.click(await panel.findByRole("button", { name: "Approve" }));
  return { onDecided };
}

function listing(state: "active" | "pending") {
  return vi.fn(async () => ({
    kind: "ok" as const,
    value: [apiKey({ keyID, state, pendingUntil: null })],
  }));
}

describe("an approval whose answer is lost", () => {
  it("says the secret is lost when the key is now active, and offers no new approval", async () => {
    const list = listing("active");
    const { onDecided } = await approveWithLostAnswer(lostDecision(), list);
    await vi.waitFor(() =>
      expect(onDecided).toHaveBeenCalledWith(lostApprovedSecret),
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("reads the key again when it still waits, before it can be approved again", async () => {
    const inner = lostDecision();
    await approveWithLostAnswer(inner, listing("pending"));
    expect(await screen.findByText(approvalStillPending)).toBeTruthy();
    expect(sentPaths(inner)).toEqual([
      "/v1/pending-api-keys/read",
      "/v1/pending-api-keys/decision",
      "/v1/pending-api-keys/read",
    ]);
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
  });

  it("offers no decision when the key cannot be checked", async () => {
    await approveWithLostAnswer(lostDecision());
    expect(await screen.findByText(approvalUnchecked)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("explains a refusal of the second read", async () => {
    let reads = 0;
    const inner = vi.fn<typeof fetch>(async (url) => {
      if (new URL(String(url)).pathname !== "/v1/pending-api-keys/read") {
        throw new TypeError("lost");
      }
      reads += 1;
      if (reads === 1) {
        return jsonAnswer(200, pending);
      }
      return jsonAnswer(404, { error: "apiKeyNotFound" });
    });
    await approveWithLostAnswer(inner, listing("pending"));
    expect(await screen.findByText(/does not exist anymore/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});
