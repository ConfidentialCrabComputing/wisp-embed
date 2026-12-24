import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOperatorAPI } from "../src/operatorAPI.js";
import type { OperatorOrganization } from "../src/operatorAPI.js";
import {
  uncertainCreation,
  unreloadedCreation,
} from "../src/operatorCreateForm.js";
import { OperatorOrganizationsScreen } from "../src/operatorOrganizationsScreen.js";
import { fakeClient, json } from "./fixtures.js";
import type { Answer } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

const publicKey = "A".repeat(43);

function organization(
  overrides: Partial<OperatorOrganization> = {},
): OperatorOrganization {
  return {
    organizationID: "11111111-1111-4111-8111-111111111111",
    name: "Northbook",
    monthlyTokenLimit: 1_000_000,
    clerkOrganizationID: null,
    createdAt: "2026-11-01T10:00:00.000Z",
    approved: true,
    enrollmentFingerprint: null,
    selfService: false,
    limitRequestedAt: null,
    ...overrides,
  };
}

function renderScreen(
  listed: OperatorOrganization[],
  answer: (request: ManagementRequest) => Answer | undefined = () => undefined,
) {
  const client = fakeClient(
    (request) => answer(request) ?? json(200, { organizations: listed }),
  );
  render(<OperatorOrganizationsScreen api={createOperatorAPI(client)} />);
  return client;
}

function lists(client: ReturnType<typeof fakeClient>): number {
  return client.requests.filter((request) => request.method === "GET").length;
}

function form() {
  return within(screen.getByRole("form", { name: "New Organization" }));
}

function fill(values: Record<string, string>): void {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(form().getByLabelText(label), { target: { value } });
  }
}

function submit(): void {
  fireEvent.click(form().getByRole("button", { name: "Create Organization" }));
}

describe("the Operator's Organization list", () => {
  it("shows each Organization with its ID, limit, Clerk link and creation date", async () => {
    renderScreen([
      organization(),
      organization({
        organizationID: "22222222-2222-4222-8222-222222222222",
        name: "Juniper",
        monthlyTokenLimit: 0,
        clerkOrganizationID: "org_Juniper",
      }),
    ]);
    const table = within(
      await screen.findByRole("table", { name: "Organizations" }),
    );
    const rows = table
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent);
    expect(rows[0]).toContain("Northbook");
    expect(rows[0]).toContain("11111111-1111-4111-8111-111111111111");
    expect(rows[0]).toContain("1,000,000");
    expect(rows[0]).toContain("Not linked");
    expect(rows[1]).toContain("org_Juniper");
  });

  it("says when there is no Organization, and explains a refused list", async () => {
    renderScreen([]);
    expect(await screen.findByText("No Organization yet.")).toBeTruthy();
    cleanup();
    renderScreen([], () => json(401, { error: "unauthenticated" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /not accepted as a Wisp Operator/,
    );
  });

  it("copies an Organization ID", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderScreen([organization()]);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Copy 11111111-1111-4111-8111-111111111111",
      }),
    );
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
    );
  });
});

describe("creating an Organization", () => {
  it("accepts only a canonical 32-byte enrollment key", async () => {
    const { enrollmentKeyError } = await import("../src/operatorMessages.js");
    expect(enrollmentKeyError(publicKey)).toBeUndefined();
    expect(enrollmentKeyError(`${"A".repeat(42)}Q`)).toBeUndefined();
    for (const invalid of [
      `${"A".repeat(42)}B`,
      `${publicKey}=`,
      `${"A".repeat(42)}+`,
      "A".repeat(42),
      "A".repeat(44),
    ]) {
      expect(enrollmentKeyError(invalid), invalid).toBeDefined();
    }
  });

  it("checks every field before it sends anything, and asks for no Clerk Organization", async () => {
    const client = renderScreen([]);
    await screen.findByText("No Organization yet.");
    expect(form().queryByLabelText(/Clerk/)).toBeNull();
    fill({ "Monthly token limit": "1.5", "Enrollment public key": "short" });
    submit();
    expect(form().getByText("Write the Organization's name.")).toBeTruthy();
    expect(
      form().getByText("Write a whole number of tokens, 0 or more."),
    ).toBeTruthy();
    expect(form().getByText(/43-character public key/)).toBeTruthy();
    expect(
      client.requests.filter((request) => request.method === "POST"),
    ).toEqual([]);
  });

  it("sends the trimmed fields, shows the new Organization ID to send and reloads the list", async () => {
    const created = {
      organizationID: "33333333-3333-4333-8333-333333333333",
      name: "Fernhill",
      monthlyTokenLimit: 500,
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const client = renderScreen([], (request) => {
      if (request.method === "POST") {
        return json(201, created);
      }
      return undefined;
    });
    await screen.findByText("No Organization yet.");
    fill({
      Name: " Fernhill ",
      "Monthly token limit": "500",
      "Enrollment public key": ` ${publicKey} `,
    });
    submit();
    const status = await screen.findByText(/Created Fernhill/);
    expect(status.closest("[role=status]")?.textContent).toContain(
      created.organizationID,
    );
    expect(
      client.requests.find((request) => request.method === "POST"),
    ).toEqual({
      method: "POST",
      path: "/v1/operator/organizations",
      body: {
        name: "Fernhill",
        monthlyTokenLimit: 500,
        enrollmentPublicKey: publicKey,
      },
    });
    await waitFor(() => expect(lists(client)).toBe(2));
    expect((form().getByLabelText("Name") as HTMLInputElement).value).toBe("");
  });

  it("puts a service issue on its field, and shows a refusal", async () => {
    const answers = [
      json(400, {
        error: "invalidRequest",
        issues: [
          { path: "enrollmentPublicKey", message: "Not an Ed25519 key" },
        ],
      }),
      json(401, { error: "unauthenticated" }),
    ];
    renderScreen([], (request) => {
      if (request.method === "POST") {
        return answers.shift();
      }
      return undefined;
    });
    await screen.findByText("No Organization yet.");
    fill({
      Name: "Trap",
      "Monthly token limit": "1",
      "Enrollment public key": publicKey,
    });
    submit();
    expect(await form().findByText("Not an Ed25519 key")).toBeTruthy();
    submit();
    expect(
      await form().findByText(/not accepted as a Wisp Operator/),
    ).toBeTruthy();
  });

  it("asks to check the list when the answer is lost, and does not resend", async () => {
    const client = renderScreen([], (request) => {
      if (request.method === "POST") {
        return { failure: "responseLost" } as Answer;
      }
      return undefined;
    });
    await screen.findByText("No Organization yet.");
    fill({
      Name: "Lost",
      "Monthly token limit": "1",
      "Enrollment public key": publicKey,
    });
    submit();
    expect(await form().findByText(uncertainCreation)).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(2));
    expect(
      client.requests.filter((request) => request.method === "POST"),
    ).toHaveLength(1);
  });

  it("sends no second creation until a reload after a lost answer succeeds", async () => {
    let listFails = false;
    const client = renderScreen([], (request) => {
      if (request.method === "POST") {
        listFails = true;
        return { failure: "responseLost" } as Answer;
      }
      if (listFails) {
        listFails = false;
        return { failure: "responseLost" } as Answer;
      }
      return undefined;
    });
    await screen.findByText("No Organization yet.");
    fill({
      Name: "Lost",
      "Monthly token limit": "1",
      "Enrollment public key": publicKey,
    });
    submit();
    expect(await form().findByText(unreloadedCreation)).toBeTruthy();
    submit();
    expect(await form().findByText(uncertainCreation)).toBeTruthy();
    expect(lists(client)).toBe(3);
    expect(
      client.requests.filter((request) => request.method === "POST"),
    ).toHaveLength(1);
    submit();
    await waitFor(() =>
      expect(
        client.requests.filter((request) => request.method === "POST"),
      ).toHaveLength(2),
    );
  });
});

describe("editing an Organization", () => {
  it("changes the monthly limit, and shows the Clerk Organization read-only", async () => {
    const client = renderScreen(
      [organization({ clerkOrganizationID: "org_North" })],
      (request) => {
        if (request.path.endsWith("/monthly-token-limit")) {
          return json(200, { ...organization(), monthlyTokenLimit: 42 });
        }
        return undefined;
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Northbook" }),
    );
    const editor = within(
      screen.getByRole("group", { name: "Edit Northbook" }),
    );
    expect(editor.queryByLabelText(/Clerk/)).toBeNull();
    expect(editor.queryByRole("button", { name: "Link" })).toBeNull();
    fireEvent.change(editor.getByLabelText("Monthly token limit"), {
      target: { value: "42" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save limit" }));
    expect(
      await screen.findByText(
        "The monthly limit of Northbook is now 42 tokens.",
      ),
    ).toBeTruthy();
    expect(
      client.requests.filter((request) => request.method === "PUT"),
    ).toEqual([
      {
        method: "PUT",
        path: "/v1/operator/organizations/11111111-1111-4111-8111-111111111111/monthly-token-limit",
        body: { monthlyTokenLimit: 42 },
      },
    ]);
    expect(
      screen.getByRole("table", { name: "Organizations" }).textContent,
    ).toContain("org_North");
  });

  it("shows a wrong limit and a refused limit on the field", async () => {
    const client = renderScreen([organization()], (request) => {
      if (request.path.endsWith("/monthly-token-limit")) {
        return json(404, { error: "organizationNotFound" });
      }
      return undefined;
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Northbook" }),
    );
    const editor = within(
      screen.getByRole("group", { name: "Edit Northbook" }),
    );
    fireEvent.change(editor.getByLabelText("Monthly token limit"), {
      target: { value: "-1" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save limit" }));
    expect(
      editor.getByText("Write a whole number of tokens, 0 or more."),
    ).toBeTruthy();
    expect(
      client.requests.filter((request) =>
        request.path.endsWith("/monthly-token-limit"),
      ),
    ).toEqual([]);
    fireEvent.change(editor.getByRole("textbox"), { target: { value: "7" } });
    fireEvent.click(editor.getByRole("button", { name: "Save limit" }));
    expect(
      await editor.findByText("This Organization no longer exists."),
    ).toBeTruthy();
    fireEvent.click(editor.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("group", { name: "Edit Northbook" })).toBeNull();
  });

  it("keeps the editor open, and every Edit locked, until a write answers", async () => {
    let answer: (response: Response) => void = () => undefined;
    renderScreen(
      [
        organization(),
        organization({
          organizationID: "22222222-2222-4222-8222-222222222222",
          name: "Southwind",
        }),
      ],
      (request) => {
        if (request.path.endsWith("/monthly-token-limit")) {
          return new Promise<Response>((resolve) => {
            answer = resolve;
          });
        }
        return undefined;
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Northbook" }),
    );
    const editor = within(
      screen.getByRole("group", { name: "Edit Northbook" }),
    );
    fireEvent.change(editor.getByLabelText("Monthly token limit"), {
      target: { value: "9" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save limit" }));
    await waitFor(() =>
      expect(
        (editor.getByRole("button", { name: "Close" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Edit Southwind",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    answer(json(404, { error: "organizationNotFound" }));
    expect(
      await editor.findByText("This Organization no longer exists."),
    ).toBeTruthy();
    expect(
      (editor.getByRole("button", { name: "Close" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (
        screen.getByRole("button", {
          name: "Edit Southwind",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("asks to check the list when a new limit is not confirmed", async () => {
    const client = renderScreen([organization()], (request) => {
      if (request.path.endsWith("/monthly-token-limit")) {
        return { failure: "responseLost" } as Answer;
      }
      return undefined;
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Northbook" }),
    );
    const editor = within(
      screen.getByRole("group", { name: "Edit Northbook" }),
    );
    fireEvent.change(editor.getByLabelText("Monthly token limit"), {
      target: { value: "9" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save limit" }));
    expect(
      await screen.findByText(/could not confirm the new limit of Northbook/),
    ).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(2));
  });
});
