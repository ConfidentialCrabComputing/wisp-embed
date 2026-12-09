import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createKeyring } from "../../src/rootKey.js";
import { call } from "../helpers/api.js";
import { startConsoleService } from "../helpers/consoleService.js";
import type { ConsoleService } from "../helpers/consoleService.js";
import { consoleOrigin } from "../helpers/memberTokens.js";
import { databaseURL, rootKey } from "../helpers/stack.js";

const clerk = vi.hoisted(() => ({
  organizationID: "",
  getToken: async (_options: { template: string; organizationId?: string }): Promise<string | null> => null,
}));

vi.mock("@clerk/react", async () => (await import("../helpers/clerkMock.js")).signedInClerk(clerk));
const { Console } = await import("@wisp-embed/console/console");

const database = new pg.Pool({ connectionString: databaseURL });
const keyring = createKeyring(rootKey);
let service: ConsoleService;

beforeAll(async () => {
  service = await startConsoleService();
  clerk.organizationID = service.clerkOrganizationID;
  clerk.getToken = () => service.memberToken(clerk.organizationID);
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await service.close();
  await database.end();
});

describe("the Console's usage groups against the service", () => {
  it("lets a Member set the rules and one group's limit, and read the group's month and report, but not End User usage", async () => {
    const { organizationID } = service.stack.organization;
    const assistantID = service.stack.assistant.assistantID;
    await database.query(
      `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, usage_group_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated)
       VALUES ($1, 'turn', 0, $2, $3, $4, $5, 'fake-model', 1200, 0, 300, false)`,
      [randomUUID(), organizationID, assistantID, Buffer.alloc(32, 3), keyring.usageGroupHash(organizationID, "cabinet-dupont")],
    );
    window.history.replaceState(null, "", "/usage");
    render(<Console serviceURL={service.stack.service.url} fetch={service.browserFetch} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show" }, { timeout: 10_000 }));
    fireEvent.click(screen.getByRole("button", { name: "Usage group settings" }));
    await screen.findByRole("button", { name: "Save rules" }, { timeout: 10_000 });
    const limit = screen.getByLabelText("Default monthly limit per group (tokens)");
    fireEvent.change(limit, { target: { value: "10000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    await screen.findByText("The rules are saved.", undefined, { timeout: 10_000 });
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    fireEvent.change(screen.getByLabelText("Usage group ID"), { target: { value: "cabinet-dupont" } });
    fireEvent.submit(screen.getByLabelText("Usage group ID"));
    const cards = within(await screen.findByLabelText("Usage group limit", undefined, { timeout: 10_000 }));
    expect(cards.getByText("10,000 tokens")).toBeTruthy();
    expect(cards.getByText("1,500 tokens")).toBeTruthy();
    expect(cards.getByText("8,500 tokens")).toBeTruthy();
    const table = await screen.findByRole("table", { name: "Usage per Assistant" }, { timeout: 10_000 });
    expect(await within(table).findByText("1,500", undefined, { timeout: 10_000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change limit" }));
    fireEvent.change(screen.getByLabelText("Own monthly limit (tokens)"), { target: { value: "2000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await screen.findByText("This group has its own limit.", { exact: false }, { timeout: 10_000 });
    const stored = await database.query<{ monthly_token_limit: string }>("SELECT monthly_token_limit FROM usage_group_limits WHERE organization_id = $1 AND usage_group_hash = $2", [organizationID, keyring.usageGroupHash(organizationID, "cabinet-dupont")]);
    expect(stored.rows).toEqual([{ monthly_token_limit: "2000" }]);
    const member = await service.memberToken(service.clerkOrganizationID);
    const endUsers = await call(service.stack.service.url, "POST", "/v1/usage/end-users", { key: member, origin: consoleOrigin, body: { from: "2026-03-01", to: "2026-03-02", endUserIDs: ["someone"] } });
    expect(endUsers.status).toBe(403);
  }, 60_000);
});
