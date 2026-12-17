import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  it("shows this UTC month's ledger per Assistant and model and per day, deleted ones included, at the service's cost, and the remaining limit after live holds", async () => {
    const { organizationID } = service.stack.organization;
    const assistantID = service.stack.assistant.assistantID;
    const deletedID = randomUUID();
    const today = `'${new Date().toISOString().slice(0, 10)}T00:00:00Z'::timestamptz`;
    const seed = (
      target: string,
      input: number,
      cached: number,
      output: number,
      createdAt = today,
      modelID = "fake-model",
      estimated = false,
    ) =>
      database.query(
        `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
         VALUES ($1, 'turn', 0, $2, $3, $4, $8, $5, $6, $7, $9, ${createdAt})`,
        [
          randomUUID(),
          organizationID,
          target,
          Buffer.alloc(32, 3),
          input,
          cached,
          output,
          modelID,
          estimated,
        ],
      );
    await seed(assistantID, 1_200, 200, 300);
    await seed(assistantID, 800, 0, 100, today, "fake-model", true);
    await seed(deletedID, 500, 0, 50);
    await seed(assistantID, 1_000_000, 0, 100_000, today, "fake-other");
    await seed(
      assistantID,
      70_000,
      0,
      7_000,
      "(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC'",
    );
    await database.query(
      `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, seconds, created_at)
       VALUES ($1, 'dictation', 0, $2, $3, $4, 'fake-transcriber', 0, 0, 0, false, 12.5, ${today})`,
      [randomUUID(), organizationID, assistantID, Buffer.alloc(32, 3)],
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
    await within(table).findAllByText("dashboard-staging", undefined, { timeout: 10_000 });
    await within(table).findByText("Fake Other", undefined, { timeout: 10_000 });
    const cells = (name: string) =>
      within(screen.getByRole("table", { name }))
        .getAllByRole("row")
        .slice(1)
        .map((entry) =>
          Array.from(entry.querySelectorAll("td"))
            .map((cell) => cell.textContent)
            .join("|"),
        );
    expect(cells("Usage per Assistant").sort()).toEqual(
      [
        `Deleted Assistant ${deletedID.slice(0, 8)}|Fake Model|500|0|50|550|0 sec|< $0.01`,
        "dashboard-staging|Fake Model|2,000|200|400|2,400 includes 1 estimated call|0 sec|< $0.01",
        "dashboard-staging|Fake Other|1,000,000|0|100,000|1,100,000|0 sec|$0.80",
        "dashboard-staging|fake-transcriber|0|0|0|0|12.5 sec|Not priced",
        "dashboard-staging|All models|1,002,000|200|100,400|1,102,400 includes 1 estimated call|12.5 sec|$0.80",
      ].sort(),
    );
    const days = cells("Usage per day");
    expect(days).toHaveLength(1);
    expect(days[0]).toMatch(/\|1,002,500\|200\|100,450\|1,102,950 includes 1 estimated call\|12\.5 sec\|\$0\.80$/);
    expect(screen.getByRole("button", { name: "Tokens" }).getAttribute("aria-pressed")).toBe("true");
    expect(
      within(screen.getByLabelText("Period total")).getByText("≈ $0.80"),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("Period total")).getByText("12.5 sec"),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("Period total")).getByText("200"),
    ).toBeTruthy();
    expect(screen.getByText(/^Includes 1 estimated call\. /)).toBeTruthy();
    const used = 1_102_950;
    const limit = within(
      await screen.findByLabelText("Organization limit", undefined, {
        timeout: 10_000,
      }),
    );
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
    expect(screen.getByLabelText("Period").textContent).toContain(
      `From ${first}`,
    );
    const choose = (picker: string, option: string) => {
      fireEvent.click(screen.getByRole("combobox", { name: picker }));
      fireEvent.click(screen.getByRole("option", { name: option }));
    };
    const totalRow = /\|1,002,500\|200\|100,450\|1,102,950 includes 1 estimated call\|12\.5 sec\|\$0\.80$/;
    choose("Group by", "Hour");
    await screen.findByRole("table", { name: "Usage per hour" }, { timeout: 10_000 });
    const hours = cells("Usage per hour");
    expect(hours).toHaveLength(1);
    expect(hours[0]).toMatch(/ at 00:00\|/);
    expect(hours[0]).toMatch(totalRow);
    choose("Group by", "Month");
    await screen.findByRole("table", { name: "Usage per month" }, { timeout: 10_000 });
    const month = now.toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
    expect(cells("Usage per month").find((entry) => entry.startsWith(`${month}|`))).toMatch(totalRow);
    expect(screen.getByLabelText("Period").textContent).toBe(`From 1 January ${now.getUTCFullYear()} to 31 December ${now.getUTCFullYear()} (UTC)`);
  }, 60_000);
});
