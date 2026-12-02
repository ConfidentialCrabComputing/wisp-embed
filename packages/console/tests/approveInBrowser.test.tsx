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
  keyDecisionRequestSchema,
  pendingKeyReadRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyRequestSent } from "../src/apiKeyCreateForm.js";
import { APIKeysScreen } from "../src/apiKeysScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import { apiKey, fakeClient, json } from "./fixtures.js";
import {
  cliKeyFile,
  expectNoPrivateKey,
  fillSigner,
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
const secret = `wek_${keyID}_c2VjcmV0`;

function service(decision: () => Response) {
  return vi.fn<typeof fetch>(async (url) => {
    if (new URL(String(url)).pathname === "/v1/pending-api-keys/read") {
      return jsonAnswer(200, pending);
    }
    return decision();
  });
}

async function readRequest(inner: ReturnType<typeof service>) {
  const onDone = vi.fn();
  const onDecided = vi.fn();
  const requested = {
    ...apiKey({ keyID, name: "web backend", state: "pending" }),
    state: "pending" as const,
    pendingUntil: pending.pendingUntil,
  };
  render(
    <KeyRequestSent
      requested={requested}
      connection={connectionOf(inner)}
      onDone={onDone}
      onDecided={onDecided}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Approve in the browser" }),
  );
  const panel = within(
    screen.getByRole("generic", { name: "Approve in the browser" }),
  );
  const key = cliKeyFile();
  await fillSigner(panel, "Enrollment key file", key.file, wispOrganizationID);
  fireEvent.click(panel.getByRole("button", { name: "Read the request" }));
  expect(await panel.findByText("user_ada")).toBeTruthy();
  return { key, panel, onDone, onDecided };
}

describe("approving a key in the browser", () => {
  it("reads the request from the service, approves it as read and shows the secret once", async () => {
    const inner = service(() => jsonAnswer(200, { ...pending, key: secret }));
    const { key, panel, onDone, onDecided } = await readRequest(inner);
    expect(panel.getByText(keyID)).toBeTruthy();
    expect(panel.getByText("Every Assistant (full access)")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(secret)).toBeTruthy();
    expect(onDecided).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button", { name: "Done" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/waits for approval/);
    expect(document.body.textContent).not.toContain("npx @usewisp");
    expect(sentPaths(inner)).toEqual([
      "/v1/pending-api-keys/read",
      "/v1/pending-api-keys/decision",
    ]);
    pendingKeyReadRequestSchema.options[0].parse(sentBodies(inner)[0]);
    const sent = keyDecisionRequestSchema.options[0].parse(sentBodies(inner)[1]);
    expect(sent).toMatchObject({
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
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("rejects the request with a signed reject", async () => {
    const inner = service(() => jsonAnswer(204));
    const { panel, onDecided } = await readRequest(inner);
    fireEvent.click(panel.getByRole("button", { name: "Reject" }));
    expect(
      await screen.findByText("The request for web backend is rejected."),
    ).toBeTruthy();
    expect(keyDecisionRequestSchema.options[0].parse(sentBodies(inner)[1]).decision).toBe(
      "reject",
    );
    expect(onDecided).toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "Done" })).toHaveLength(1);
  });

  it("explains a refusal of the approval or of the rejection", async () => {
    const changed = await readRequest(
      service(() => jsonAnswer(409, { error: "pendingKeyChanged" })),
    );
    fireEvent.click(changed.panel.getByRole("button", { name: "Approve" }));
    expect(
      await changed.panel.findByText(/changed after you read it/),
    ).toBeTruthy();
    fireEvent.click(changed.panel.getByRole("button", { name: "Reject" }));
    expect(
      await changed.panel.findByText(/changed after you read it/),
    ).toBeTruthy();
    fireEvent.click(changed.panel.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("button", { name: "Approve in the browser" }),
    ).toBeTruthy();
    expect(changed.onDecided).not.toHaveBeenCalled();
  });

  it("explains a request the service no longer has", async () => {
    const inner = vi.fn<typeof fetch>(async () =>
      jsonAnswer(404, { error: "apiKeyNotFound" }),
    );
    render(
      <KeyRequestSent
        requested={{
          ...apiKey({ keyID, state: "pending" }),
          state: "pending",
          pendingUntil: pending.pendingUntil,
        }}
        connection={connectionOf(inner)}
        onDone={vi.fn()}
        onDecided={vi.fn()}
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
    expect(await panel.findByText(/does not exist anymore/)).toBeTruthy();
  });
});

describe("the API keys screen with the browser approval", () => {
  it("opens the approval from a pending row and reloads the list after the decision", async () => {
    const client = fakeClient((request) => {
      if (request.path === "/v1/assistants") {
        return json(200, { assistants: [] });
      }
      return json(200, {
        apiKeys: [
          apiKey({
            keyID,
            name: "web backend",
            state: "pending",
            pendingUntil: pending.pendingUntil,
          }),
        ],
      });
    });
    const inner = service(() => jsonAnswer(204));
    render(
      <APIKeysScreen
        api={createManagementAPI(client)}
        connection={connectionOf(inner)}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Approve web backend",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve in the browser" }));
    const panel = within(screen.getByRole("generic", { name: "Approve in the browser" }));
    await fillSigner(panel, "Enrollment key file", cliKeyFile().file, wispOrganizationID);
    fireEvent.click(panel.getByRole("button", { name: "Read the request" }));
    fireEvent.click(await panel.findByRole("button", { name: "Reject" }));
    expect(
      await screen.findByText("The request for web backend is rejected."),
    ).toBeTruthy();
    const lists = () =>
      client.requests.filter((request) => request.path === "/v1/api-keys").length;
    await vi.waitFor(() => expect(lists()).toBe(2));
  });
});
