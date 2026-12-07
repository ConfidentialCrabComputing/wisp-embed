import { cleanup, render, screen, within } from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it } from "vitest";
import type { Usage } from "../src/managementAPI.js";
import { createManagementAPI } from "../src/managementAPI.js";
import { monthDates, UsageScreen } from "../src/usageScreen.js";
import { assistant, deferred, fakeClient, json, models } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

type Handler = (request: ManagementRequest) => Answer | undefined;

const zone = process.env.TZ;

afterEach(() => {
  cleanup();
  if (zone === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = zone;
  }
});

const usage: Usage = {
  month: "2026-02",
  organization: {
    monthlyTokenLimit: 1_000_000,
    usedTokens: 1_365,
    remainingTokens: 990_000,
  },
  assistants: [
    {
      assistantID: "a1",
      inputTokens: 1_150,
      cachedInputTokens: 40,
      outputTokens: 115,
      dictatedSeconds: 12,
    },
    {
      assistantID: "gone",
      inputTokens: 90,
      cachedInputTokens: 0,
      outputTokens: 10,
      dictatedSeconds: 0,
    },
  ],
};

function usageService(
  body: Usage,
  override: Handler = () => undefined,
): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    if (request.path === "/v1/assistants") {
      return json(200, { assistants: [assistant()] });
    }
    if (request.path === "/v1/models") {
      return json(200, { models });
    }
    return json(200, body);
  });
}

function renderScreen(client: FakeClient) {
  return render(<UsageScreen api={createManagementAPI(client)} />);
}

describe("the usage screen", () => {
  it("shows input, output and total tokens per Assistant, including deleted ones, and the Organization limit as returned", async () => {
    const client = usageService(usage);
    renderScreen(client);
    const table = await screen.findByRole("table", {
      name: "Usage per Assistant",
    });
    const rows = within(table)
      .getAllByRole("row")
      .map((row) => row.textContent);
    expect(rows).toEqual([
      "AssistantInput tokensOutput tokensTotal tokensEst. cost",
      "Support1,1501151,265< $0.01",
      "Deleted Assistant9010100—",
    ]);
    const limit = screen.getByLabelText("Organization limit");
    expect(within(limit).getByText("1,000,000 tokens")).toBeTruthy();
    expect(within(limit).getByText("1,365 tokens")).toBeTruthy();
    expect(within(limit).getByText("990,000 tokens")).toBeTruthy();
    expect(
      screen.getByText("From 1 February 2026 to 28 February 2026 (UTC)"),
    ).toBeTruthy();
    expect(screen.queryByText(/cached/i)).toBeNull();
    expect(screen.queryByText(/second|dictat/i)).toBeNull();
    expect(
      client.requests.filter((request) => request.path === "/v1/usage"),
    ).toHaveLength(1);
  });

  it("estimates the cost in USD at each Assistant's model price, cached input at its own rate", async () => {
    const [first, deleted] = usage.assistants;
    renderScreen(
      usageService({
        ...usage,
        assistants: [
          {
            ...first,
            assistantID: "a1",
            inputTokens: 2_000_000,
            cachedInputTokens: 1_000_000,
            outputTokens: 500_000,
          },
          { ...deleted, assistantID: "gone" },
        ],
      }),
    );
    const table = await screen.findByRole("table", {
      name: "Usage per Assistant",
    });
    expect(await within(table).findByText("$2.50")).toBeTruthy();
    expect(within(table).getByText("—")).toBeTruthy();
    expect(
      within(screen.getByLabelText("Organization limit")).getByText("≈ $2.50"),
    ).toBeTruthy();
  });

  it("derives the UTC month bounds whatever the local time zone", () => {
    for (const timeZone of [
      "Pacific/Kiritimati",
      "America/Los_Angeles",
      "UTC",
    ]) {
      process.env.TZ = timeZone;
      expect(monthDates("2026-01")).toEqual({
        start: "1 January 2026",
        end: "31 January 2026",
      });
      expect(monthDates("2028-02")).toEqual({
        start: "1 February 2028",
        end: "29 February 2028",
      });
      expect(monthDates("2026-12")).toEqual({
        start: "1 December 2026",
        end: "31 December 2026",
      });
    }
  });

  it("shows a lookup state, not Deleted Assistant, while names load or when they fail", async () => {
    const names = deferred<Response>();
    renderScreen(
      usageService(usage, (request) => {
        if (request.path === "/v1/assistants") {
          return names.promise;
        }
        return undefined;
      }),
    );
    expect(
      await screen.findAllByText("Loading the Assistant name…"),
    ).toHaveLength(2);
    expect(screen.queryByText("Deleted Assistant")).toBeNull();
    names.resolve(json(503, { error: "memberAuthUnavailable" }));
    expect(
      await screen.findByText("Assistant gone (name not loaded)"),
    ).toBeTruthy();
    expect(screen.queryByText("Deleted Assistant")).toBeNull();
  });

  it("says when there is no usage this month", async () => {
    renderScreen(usageService({ ...usage, assistants: [] }));
    expect(await screen.findByText("No usage this month.")).toBeTruthy();
  });

  it("explains a refusal and an unknown outcome", async () => {
    renderScreen(
      usageService(usage, (request) => {
        if (request.path === "/v1/usage") {
          return json(401, { error: "unauthenticated" });
        }
        return undefined;
      }),
    );
    expect(
      await screen.findByText(/Your sign-in could not be verified/),
    ).toBeTruthy();
    cleanup();
    renderScreen(
      usageService(usage, (request) => {
        if (request.path === "/v1/usage") {
          return { failure: "responseLost" };
        }
        return undefined;
      }),
    );
    expect(
      await screen.findByText("The usage could not be loaded."),
    ).toBeTruthy();
  });

  it("drops the usage that arrives after unmount", async () => {
    const pending = deferred<Response>();
    const view = renderScreen(
      usageService(usage, (request) => {
        if (request.path === "/v1/usage") {
          return pending.promise;
        }
        return undefined;
      }),
    );
    expect(screen.getByText("Loading usage…")).toBeTruthy();
    view.unmount();
    pending.resolve(json(200, usage));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByRole("table")).toBeNull();
  });
});
