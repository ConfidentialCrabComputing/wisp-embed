import { randomUUID } from "node:crypto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  call,
  createTestAssistant,
  createTestKey,
  testDocument,
} from "../helpers/api.js";
import { readPendingKey } from "@usewisp/embed-server/keyApproval";
import { startConsoleService } from "../helpers/consoleService.js";
import type { ConsoleService } from "../helpers/consoleService.js";
import { signerOptions } from "../helpers/keyApproval.js";
import { passkeyUserHandle, registerTestPasskey } from "../helpers/passkeys.js";
import { createSoftAuthenticator } from "../helpers/softAuthenticator.js";
import { installWebAuthn, uninstallWebAuthn } from "../../../console/tests/webAuthnHarness.js";
import { consoleOrigin } from "../helpers/memberTokens.js";

const clerk = vi.hoisted(() => ({
  organizationID: "",
  getToken: async (_options: {
    template: string;
    organizationId?: string;
  }): Promise<string | null> => null,
}));

vi.mock("@clerk/react", async () => (await import("../helpers/clerkMock.js")).signedInClerk(clerk));
const { Console } = await import("@wisp-embed/console/console");

let service: ConsoleService;

beforeAll(async () => {
  service = await startConsoleService();
  clerk.organizationID = service.clerkOrganizationID;
  clerk.getToken = () => service.memberToken(clerk.organizationID);
});

afterEach(() => {
  cleanup();
  uninstallWebAuthn();
});

afterAll(async () => {
  await service.close();
});

function open(path: string): void {
  window.history.replaceState(null, "", path);
  render(
    <Console
      serviceURL={service.stack.service.url}
      fetch={service.browserFetch}
    />,
  );
}

async function loaded(): Promise<void> {
  await waitFor(
    () =>
      expect(
        screen.queryByRole("status", { name: "Loading the Console" }),
      ).toBeNull(),
    { timeout: 10_000 },
  );
}

async function find(text: string | RegExp): Promise<HTMLElement> {
  await loaded();
  return screen.findByText(text, undefined, { timeout: 10_000 });
}

function row(name: string): HTMLElement {
  const cell = within(
    screen.getByRole("table", { name: "API keys" }),
  ).getByText(name);
  return cell.closest("tr") as HTMLElement;
}

function revoke(name: string): void {
  fireEvent.click(screen.getByRole("button", { name: `Revoke ${name}` }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
}

async function asMember(method: string, path: string, body?: unknown) {
  return call(service.stack.service.url, method, path, {
    key: await service.memberToken(service.clerkOrganizationID),
    origin: consoleOrigin,
    body,
  });
}

describe("the Console's API keys against the service", () => {
  it("lists keys with their reach and last use, revokes one so it gets 401, and explains lastFullAccessKey", async () => {
    const { url } = service.stack.service;
    const assistantID = service.stack.assistant.assistantID;
    const second = await createTestAssistant(
      url,
      service.stack.key,
      testDocument({ name: "second-assistant" }),
    );
    const restricted = await createTestKey(url, service.stack.key, {
      name: "widget-key",
      assistantIDs: [assistantID],
    });
    const stale = await createTestKey(url, service.stack.key, {
      name: "stale-key",
      assistantIDs: [second.assistantID],
    });
    open("/api-keys");
    await find("widget-key");
    expect(
      await within(row("widget-key")).findByText("dashboard-staging"),
    ).toBeTruthy();
    expect(within(row("widget-key")).getByText("Never")).toBeTruthy();
    expect(
      within(row(service.stack.organization.apiKey.name)).getByText(
        "All Assistants",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(restricted.key);

    expect(
      (
        await call(url, "GET", `/v1/assistants/${assistantID}`, {
          key: restricted.key,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(url, "GET", `/v1/assistants/${second.assistantID}`, {
          key: restricted.key,
        })
      ).status,
    ).toBe(404);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(within(row("widget-key")).queryByText("Never")).toBeNull(),
    );

    revoke("widget-key");
    await find("Revoked widget-key.");
    expect(screen.queryByText("widget-key")).toBeNull();
    expect(
      (
        await call(url, "GET", `/v1/assistants/${assistantID}`, {
          key: restricted.key,
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await call(url, "DELETE", `/v1/api-keys/${stale.keyID}`, {
          key: service.stack.key,
        })
      ).status,
    ).toBe(204);
    revoke("stale-key");
    await find("Revoked stale-key.");
    expect(screen.queryByText("stale-key")).toBeNull();

    revoke(service.stack.organization.apiKey.name);
    await find(/First get another key that reaches every Assistant/);
    expect(
      (await call(url, "GET", "/v1/assistants", { key: service.stack.key }))
        .status,
    ).toBe(200);
  }, 60_000);

  it("requests a key as a Member with no secret, which works only once the enrollment key approves it in the browser", async () => {
    const { url } = service.stack.service;
    open("/api-keys");
    fireEvent.click(await screen.findByRole("button", { name: "Request key" }, { timeout: 10_000 }));
    const form = within(screen.getByRole("form", { name: "Request an API key" }));
    fireEvent.change(form.getByRole("textbox"), { target: { value: "console-made" } });
    fireEvent.click(form.getByRole("button", { name: "Request key" }));
    const panel = within((await find(/waits for approval/)).closest("[role=status]") as HTMLElement);
    const keyID = String(panel.getByRole("button", { name: /^Copy / }).getAttribute("aria-label")).replace("Copy ", "");
    await waitFor(() => expect(within(row("console-made")).getByText(/^Expires /)).toBeTruthy());
    expect(document.body.textContent).not.toContain("wek_");
    fireEvent.click(within(row("console-made")).getByRole("button", { name: "Approve console-made" }));
    const approval = within(screen.getByRole("dialog", { name: "Approve the key “console-made”" }));
    expect(approval.getByText(keyID)).toBeTruthy();
    const pem = service.stack.organization.enrollmentPrivateKey;
    fireEvent.change(await approval.findByLabelText("Enrollment key file", undefined, { timeout: 10_000 }), {
      target: { files: [new File([pem], "enrollment-key.pem")] },
    });
    await approval.findByText(/Key fingerprint/);
    const approve = approval.getByRole("button", { name: "Approve" });
    await waitFor(() => expect(approve).toHaveProperty("disabled", false), { timeout: 10_000 });
    fireEvent.click(approve);
    fireEvent.click(await approval.findByRole("button", { name: "Click to reveal" }, { timeout: 10_000 }));
    const secret = String(approval.getByText(/^wek_/).textContent);
    expect((await call(url, "GET", "/v1/assistants", { key: secret })).status).toBe(200);
    fireEvent.click(approval.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(within(row("console-made")).getByText("Active")).toBeTruthy());
    expect(document.body.textContent).not.toContain(secret);
    expect((await call(url, "DELETE", `/v1/api-keys/${keyID}`, { key: service.stack.key })).status).toBe(204);
  }, 60_000);

  it("approves a requested key in the browser with a passkey of the Organization", async () => {
    const { url } = service.stack.service;
    const authenticator = createSoftAuthenticator();
    await registerTestPasskey(url, service.stack.organization, authenticator, "MacBook");
    installWebAuthn({ authenticator, userHandle: passkeyUserHandle(service.stack.organization.organizationID) });
    const requested = await asMember("POST", "/v1/api-keys", { name: "passkey-made" });
    expect(requested.status).toBe(202);
    open("/api-keys");
    fireEvent.click(await screen.findByRole("button", { name: "Approve passkey-made" }, { timeout: 10_000 }));
    const approval = within(screen.getByRole("dialog", { name: "Approve the key “passkey-made”" }));
    expect(approval.getByText(String(requested.body.keyID))).toBeTruthy();
    const passkey = await approval.findByRole("radio", { name: "A passkey" }, { timeout: 10_000 });
    await waitFor(() => expect(passkey.getAttribute("aria-checked")).toBe("true"));
    const approve = approval.getByRole("button", { name: "Approve" });
    await waitFor(() => expect(approve).toHaveProperty("disabled", false), { timeout: 10_000 });
    fireEvent.click(approve);
    fireEvent.click(await approval.findByRole("button", { name: "Click to reveal" }, { timeout: 10_000 }));
    const secret = String(approval.getByText(/^wek_/).textContent);
    expect((await call(url, "GET", "/v1/assistants", { key: secret })).status).toBe(200);
    expect((await call<{ passkeys: { lastUsedAt: string | null }[] }>(url, "GET", "/v1/passkeys", { key: service.stack.key })).body.passkeys[0]?.lastUsedAt).not.toBeNull();
    expect((await call(url, "DELETE", `/v1/api-keys/${String(requested.body.keyID)}`, { key: service.stack.key })).status).toBe(204);
  }, 60_000);

  it("cancels a request, after which the enrollment key holder cannot approve it", async () => {
    const { url } = service.stack.service;
    const owner = signerOptions(url, service.stack.organization.organizationID, service.stack.organization.enrollmentPrivateKey);
    const requested = await asMember("POST", "/v1/api-keys", { name: "to-cancel" });
    expect(requested.status).toBe(202);
    open("/api-keys");
    await find("to-cancel");
    fireEvent.click(screen.getByRole("button", { name: "Cancel request to-cancel" }));
    await find("Cancelled the request for to-cancel.");
    await expect(readPendingKey(owner, String(requested.body.keyID))).rejects.toMatchObject({ failure: { httpStatus: 404 } });
  }, 60_000);

  it("lets an Organization A Member reach none of Organization B's files, keys or usage", async () => {
    const other = service.other.organization;
    const otherAssistant = await createTestAssistant(
      service.stack.service.url,
      other.apiKey.key,
      testDocument({ name: "other-assistant" }),
    );
    const fileID = randomUUID();
    const filePath = `/v1/assistants/${otherAssistant.assistantID}/knowledge-base/files/${fileID}`;
    expect(
      (
        await call(service.stack.service.url, "PUT", filePath, {
          key: other.apiKey.key,
          body: { name: "b.md", mediaType: "text/markdown", content: "# B" },
        })
      ).status,
    ).toBe(202);
    expect(
      (
        await asMember(
          "GET",
          `/v1/assistants/${otherAssistant.assistantID}/knowledge-base`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await asMember(
          "PUT",
          `/v1/assistants/${otherAssistant.assistantID}/knowledge-base/files/${randomUUID()}`,
          { name: "a.md", mediaType: "text/markdown", content: "# A" },
        )
      ).status,
    ).toBe(404);
    expect((await asMember("DELETE", filePath)).status).toBe(404);
    expect(
      (await asMember("DELETE", `/v1/api-keys/${other.apiKey.keyID}`)).status,
    ).toBe(404);
    const keys = await asMember("GET", "/v1/api-keys");
    expect(JSON.stringify(keys.body)).not.toContain(other.apiKey.keyID);
    const usage = await asMember("GET", "/v1/usage");
    expect(usage.status).toBe(200);
    expect(JSON.stringify(usage.body)).not.toContain(
      otherAssistant.assistantID,
    );
    const files = await call<{ files: unknown[] }>(
      service.stack.service.url,
      "GET",
      `/v1/assistants/${otherAssistant.assistantID}/knowledge-base`,
      { key: other.apiKey.key },
    );
    expect(files.body.files).toHaveLength(1);
    expect(
      (
        await call(service.stack.service.url, "GET", "/v1/assistants", {
          key: other.apiKey.key,
        })
      ).status,
    ).toBe(200);
  });
});
