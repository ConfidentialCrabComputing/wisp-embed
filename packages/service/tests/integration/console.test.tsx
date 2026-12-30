import { randomBytes } from "node:crypto";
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
import { call } from "../helpers/api.js";
import { linkTestConsole } from "../helpers/onboarding.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { modelRequests, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const clerk = vi.hoisted(() => ({
  organizationID: "",
  tokens: [] as string[],
  getToken: async (_options: { template: string; organizationId?: string }): Promise<string | null> =>
    null,
}));

vi.mock("@clerk/react", async () => (await import("../helpers/clerkMock.js")).signedInClerk(clerk));

const { Console, memberTokenTemplate } =
  await import("@wisp-embed/console/console");

const clerkOrganizationID = `org_Console${randomBytes(6).toString("hex")}`;
const promptMarker = "Console-Prompt-Marker-5c2e";
const toolMarker = "consoleToolMarker";
let issuer: MemberIssuer;
let stack: Stack;
const outer: { url: string; headers: Record<string, string>; body: string }[] =
  [];

function text(body: BodyInit | null | undefined): string {
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString("latin1");
  }
  return String(body ?? "");
}

const browserFetch: typeof fetch = async (input, init) => {
  const headers = {
    ...Object.fromEntries(new Headers(init?.headers)),
    origin: consoleOrigin,
  };
  outer.push({ url: String(input), headers, body: text(init?.body) });
  return fetch(input, { ...init, headers });
};

beforeAll(async () => {
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL) });
  await linkTestConsole(stack.service.url, stack.organization, clerkOrganizationID);
  clerk.organizationID = clerkOrganizationID;
  clerk.getToken = async (options) => {
    expect(options).toEqual({ template: memberTokenTemplate, organizationId: clerkOrganizationID });
    const token = await issuer.sign({ jti: randomBytes(8).toString("hex") });
    clerk.tokens.push(token);
    return token;
  };
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
});

function change(label: string, value: string): void {
  // The first match is the Assistant's own field: a Client Tool repeats Name.
  fireEvent.change(screen.getAllByLabelText(label)[0] as HTMLElement, { target: { value } });
}

function changeTool(tool: number, label: string, value: string): void {
  const field = within(screen.getByLabelText("Client Tools")).getAllByLabelText(label)[tool - 1];
  fireEvent.change(field as HTMLElement, { target: { value } });
}

describe("the Console against the service", () => {
  it("edits every field of an Assistant through the encrypted channel, and the next Turn uses it", async () => {
    render(<Console serviceURL={stack.service.url} fetch={browserFetch} />);
    const list = await screen.findByRole("list", { name: "Assistants" });
    fireEvent.click(await within(list).findByText("dashboard-staging"));
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /^Fake other/i })).toBeTruthy(),
    );
    const listed = await call<{ assistants: { assistantID: string; document: { name: string } }[] }>(stack.service.url, "GET", "/v1/assistants", { key: stack.key });
    expect(listed.status).toBe(200);
    const staging = listed.body.assistants.find((each) => each.document.name === "dashboard-staging");
    if (!staging) {
      throw new Error("GET /v1/assistants does not list dashboard-staging");
    }
    expect(await screen.findByRole("button", { name: `Copy ${staging.assistantID}` })).toBeTruthy();
    change("Name", "console-edited");
    change("Model", "fake-other");
    change("Prompt template", `${promptMarker} for the {{plan}} plan.`);
    fireEvent.click(screen.getByRole("button", { name: "Add Client Tool" }));
    changeTool(1, "Name", toolMarker);
    changeTool(1, "Description", "Reads a value");
    changeTool(1, "Parameters (JSON Schema)", '{"type":"object","properties":{"id":{"type":"string"}}}');
    changeTool(1, "Timeout (seconds)", "40");
    change("Tokens per End User per day", "900000");
    change("Concurrent Turns per End User", "4");
    change("Assistant tokens per day", "5000000");
    change("Assistant tokens per month", "90000000");
    change("Concurrent Turns on the Assistant", "20");
    change("Image bytes", "4096");
    change("Images per message", "2");
    change("Retention (minutes)", "30");
    change(
      "Allowed origins (one per line)",
      "https://app.example.com\nhttps://second.example.com",
    );
    fireEvent.click(screen.getByLabelText("Enable dictation"));
    fireEvent.click(screen.getByLabelText("Realtime dictation"));
    fireEvent.click(screen.getByLabelText("Cancel replies on disconnect"));
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    expect(
      await screen.findByText(
        "Saved console-edited. The next Turn uses this configuration.",
        undefined,
        { timeout: 5_000 },
      ),
    ).toBeTruthy();

    const stored = await call<{ document: Record<string, unknown> }>(
      stack.service.url,
      "GET",
      `/v1/assistants/${stack.assistant.assistantID}`,
      { key: stack.key },
    );
    expect(stored.body.document).toEqual({
      name: "console-edited",
      access: "endUser",
      prompt: {
        template: `${promptMarker} for the {{plan}} plan.`,
        variables: ["plan"],
      },
      model: "fake-other",
      clientTools: [
        {
          name: toolMarker,
          description: "Reads a value",
          parameters: {
            type: "object",
            properties: { id: { type: "string" } },
          },
          timeoutSeconds: 40,
        },
      ],
      limits: {
        tokensPerEndUserPerDay: 900000,
        concurrentTurnsPerEndUser: 4,
        tokensPerDay: 5000000,
        tokensPerMonth: 90000000,
        concurrentTurns: 20,
        imageBytes: 4096,
        imagesPerMessage: 2,
        documentBytes: 10485760,
        documentsPerMessage: 5,
      },
      retentionMinutes: 30,
      allowedOrigins: ["https://app.example.com", "https://second.example.com"],
      dictation: true,
      realtimeDictation: true,
      cancelOnDisconnect: true,
    });

    const sent = modelRequests(stack.fake).length;
    expect(await stack.conversation.sendMessage("Hi")).toMatchObject({
      status: "completed",
    });
    const request = modelRequests(stack.fake)[sent]?.body ?? "";
    expect(request).toContain(promptMarker);
    expect(request).toContain(toolMarker);
  });

  it("shows service field errors for an invalid document", async () => {
    render(<Console serviceURL={stack.service.url} fetch={browserFetch} />);
    fireEvent.click(
      await within(
        await screen.findByRole("list", { name: "Assistants" }),
      ).findByText("console-edited"),
    );
    change("Allowed origins (one per line)", "not an origin");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    expect(
      await screen.findByText(/An origin is written exactly as/),
    ).toBeTruthy();
  });

  it("sent only handshakes and sealed frames, with no outer credential, token or configuration marker", () => {
    expect(outer.length).toBeGreaterThan(0);
    const handshakes = outer.filter(
      (request) => new URL(request.url).pathname === "/v1/handshake",
    );
    for (const request of outer) {
      expect(new URL(request.url).pathname).toMatch(
        /^\/v1\/(handshake|c\/[^/]+)$/,
      );
      expect(Object.keys(request.headers)).not.toContain("authorization");
      const visible = `${request.url} ${JSON.stringify(request.headers)} ${request.body}`;
      for (const secret of [
        ...clerk.tokens,
        promptMarker,
        toolMarker,
        "console-edited",
      ]) {
        expect(visible).not.toContain(secret);
      }
    }
    expect(new Set(clerk.tokens).size).toBeGreaterThan(2);
    expect(handshakes).toHaveLength(2);
  });
});
