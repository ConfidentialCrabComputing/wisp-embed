import { randomBytes } from "node:crypto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { call, operatorToken } from "../helpers/api.js";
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

vi.mock("@clerk/react", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) => (when === "signed-in" && <>{children}</>) || null,
  SignIn: () => null,
  OrganizationSwitcher: () => null,
  OrganizationProfile: () => null,
  UserButton: () => null,
  useAuth: () => ({ getToken: clerk.getToken }),
  useOrganization: () => ({ organization: { id: clerk.organizationID } }),
}));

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
  const linked = await call(
    stack.service.url,
    "PUT",
    `/v1/operator/organizations/${stack.organization.organizationID}/clerk-organization`,
    {
      operator: operatorToken,
      body: { clerkOrganizationID },
    },
  );
  expect(linked.status).toBe(204);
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
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("the Console against the service", () => {
  it("edits every field of an Assistant through the encrypted channel, and the next Turn uses it", async () => {
    render(<Console serviceURL={stack.service.url} fetch={browserFetch} />);
    const list = await screen.findByRole("list", { name: "Assistants" });
    fireEvent.click(await within(list).findByText("dashboard-staging"));
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /^Fake other/i })).toBeTruthy(),
    );
    change("Name", "console-edited");
    change("Model", "fake-other");
    change("Prompt template", `${promptMarker} for the {{plan}} plan.`);
    fireEvent.click(screen.getByRole("button", { name: "Add Client Tool" }));
    change("Tool 1 name", toolMarker);
    change("Tool 1 description", "Reads a value");
    change(
      "Tool 1 parameters (JSON Schema)",
      '{"type":"object","properties":{"id":{"type":"string"}}}',
    );
    change("Tool 1 timeout (seconds)", "40");
    change("Tokens per End User per day", "900000");
    change("Concurrent Turns per End User", "4");
    change("Image bytes", "4096");
    change("Images per message", "2");
    change("Retention (minutes)", "30");
    change(
      "Allowed origins (one per line)",
      "https://app.example.com\nhttps://second.example.com",
    );
    fireEvent.click(screen.getByLabelText("Enable dictation"));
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
        imageBytes: 4096,
        imagesPerMessage: 2,
      },
      retentionMinutes: 30,
      allowedOrigins: ["https://app.example.com", "https://second.example.com"],
      dictation: true,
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
