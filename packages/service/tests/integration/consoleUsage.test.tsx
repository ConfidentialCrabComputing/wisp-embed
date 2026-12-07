import { randomUUID } from "node:crypto";
import { cleanup, render, screen, within } from "@testing-library/react";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { startConsoleService } from "../helpers/consoleService.js";
import type { ConsoleService } from "../helpers/consoleService.js";
import { databaseURL } from "../helpers/stack.js";

const clerk = vi.hoisted(() => ({
  organizationID: "",
  getToken: async (_options: {
    template: string;
    organizationId?: string;
  }): Promise<string | null> => null,
}));

vi.mock("@clerk/react", async () => (await import("../helpers/clerkMock.js")).signedInClerk(clerk));
const { Console } = await import("@wisp-embed/console/console");

const database = new pg.Pool({ connectionString: databaseURL });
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

function open(path: string): void {
  window.history.replaceState(null, "", path);
  render(
    <Console
      serviceURL={service.stack.service.url}
      fetch={service.browserFetch}
    />,
  );
}

describe("the Console's usage against the service", () => {
  it("shows this UTC month's ledger per Assistant, deleted ones included, and the remaining limit after live holds", async () => {
    const { organizationID } = service.stack.organization;
    const assistantID = service.stack.assistant.assistantID;
    const deletedID = randomUUID();
    const seed = (
      target: string,
      input: number,
      cached: number,
      output: number,
      createdAt = "now()",
    ) =>
      database.query(
        `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
         VALUES ($1, 'turn', 0, $2, $3, $4, 'fake-model', $5, $6, $7, false, ${createdAt})`,
        [
          randomUUID(),
          organizationID,
          target,
          Buffer.alloc(32, 3),
          input,
          cached,
          output,
        ],
      );
    await seed(assistantID, 1_200, 200, 300);
    await seed(assistantID, 800, 0, 100);
    await seed(deletedID, 500, 0, 50);
    await seed(
      assistantID,
      70_000,
      0,
      7_000,
      "(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC'",
    );
    await database.query(
      "INSERT INTO usage_holds (turn_id, organization_id, assistant_id, end_user_hash, tokens, expires_at) VALUES ($1, $2, $3, $4, 4000, now() + interval '1 hour')",
      [randomUUID(), organizationID, assistantID, Buffer.alloc(32, 4)],
    );
    open("/usage");
    const table = await screen.findByRole(
      "table",
      { name: "Usage per Assistant" },
      { timeout: 10_000 },
    );
    await within(table).findByText("dashboard-staging", undefined, { timeout: 10_000 });
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((entry) =>
        Array.from(entry.querySelectorAll("td"))
          .slice(0, 4)
          .map((cell) => cell.textContent)
          .join(""),
      );
    expect(rows.sort()).toEqual(
      ["Deleted Assistant50050550", "dashboard-staging2,0004002,400"].sort(),
    );
    const used = 2_950;
    const limit = within(screen.getByLabelText("Organization limit"));
    expect(limit.getByText("1,000,000,000 tokens")).toBeTruthy();
    expect(limit.getByText(`${used.toLocaleString("en")} tokens`)).toBeTruthy();
    expect(
      limit.getByText(
        `${(1_000_000_000 - used - 4_000).toLocaleString("en")} tokens`,
      ),
    ).toBeTruthy();
    const now = new Date();
    const first = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    ).toLocaleDateString("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    expect(screen.getByLabelText("Month").textContent).toContain(
      `From ${first}`,
    );
  }, 60_000);
});
