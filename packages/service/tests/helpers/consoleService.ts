import { randomBytes, randomUUID } from "node:crypto";
import { call, createTestOrganization, operatorToken } from "./api.js";
import type { TestOrganization } from "./api.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "./memberTokens.js";
import type { MemberIssuer } from "./memberTokens.js";
import { startStack, waitFor } from "./stack.js";
import type { Stack } from "./stack.js";

export interface ObservedExchange {
  url: string;
  headers: Record<string, string>;
  body: string;
  response: Promise<string>;
}

export interface HeldResponse {
  held: () => boolean;
  release: () => void;
}

interface Hold {
  matches: (body: string) => boolean;
  gate: Promise<void>;
  held: boolean;
}

export interface ConsoleService {
  issuer: MemberIssuer;
  stack: Stack;
  clerkOrganizationID: string;
  other: { organization: TestOrganization; clerkOrganizationID: string };
  exchanges: ObservedExchange[];
  tokens: string[];
  browserFetch: typeof fetch;
  memberToken: (clerkOrganizationID: string) => Promise<string>;
  loseNextResponse: () => void;
  holdResponse: (matches: (body: string) => boolean) => HeldResponse;
  close: () => Promise<void>;
}

function text(body: BodyInit | null | undefined): string {
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString("latin1");
  }
  return String(body ?? "");
}

/*
 * Starts the service with Member sign-in, links one Clerk Organization to the
 * stack's Organization and creates a second linked Organization. The browser
 * fetch records every outer exchange and can drop the next tunnel response or
 * hold the next one whose sealed request matches, each after the service has
 * answered it.
 */
export async function startConsoleService(): Promise<ConsoleService> {
  const clerkOrganizationID = `org_Screens${randomBytes(6).toString("hex")}`;
  const otherClerkOrganizationID = `org_Other${randomBytes(6).toString("hex")}`;
  const issuer = await startMemberIssuer(clerkOrganizationID);
  const stack = await startStack({
    memberAuth: memberAuthConfig(issuer.jwksURL),
  });
  const linked = await call(
    stack.service.url,
    "PUT",
    `/v1/operator/organizations/${stack.organization.organizationID}/clerk-organization`,
    {
      operator: operatorToken,
      body: { clerkOrganizationID },
    },
  );
  if (linked.status !== 204) {
    throw new Error(`Linking the Clerk Organization answered ${linked.status}`);
  }
  const otherOrganization = await createTestOrganization(
    stack.service.url,
    "Other",
    otherClerkOrganizationID,
  );
  const exchanges: ObservedExchange[] = [];
  const tokens: string[] = [];
  let lose = false;
  let hold: Hold | undefined;
  const browserFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = {
      ...Object.fromEntries(new Headers(init?.headers)),
      origin: consoleOrigin,
    };
    const response = await fetch(input, { ...init, headers });
    exchanges.push({
      url,
      headers,
      body: text(init?.body),
      response: response
        .clone()
        .text()
        .catch(() => ""),
    });
    if (!url.includes("/v1/c/")) {
      return response;
    }
    if (lose) {
      lose = false;
      await response.arrayBuffer();
      throw new TypeError("The network dropped the response");
    }
    const body = text(init?.body);
    const chosen = hold;
    if (chosen?.matches(body)) {
      hold = undefined;
      chosen.held = true;
      await chosen.gate;
    }
    return response;
  };
  return {
    issuer,
    stack,
    clerkOrganizationID,
    other: {
      organization: otherOrganization,
      clerkOrganizationID: otherClerkOrganizationID,
    },
    exchanges,
    tokens,
    browserFetch,
    memberToken: async (organizationID) => {
      const token = await issuer.sign({
        o: { id: organizationID },
        jti: randomBytes(8).toString("hex"),
      });
      tokens.push(token);
      return token;
    },
    loseNextResponse: () => {
      lose = true;
    },
    holdResponse: (matches) => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const chosen: Hold = { matches, gate, held: false };
      hold = chosen;
      return { held: () => chosen.held, release };
    },
    close: async () => {
      await stack.close();
      await issuer.close();
    },
  };
}

export interface KnowledgeBase {
  revision: number;
  files: { fileID: string; name: string; state: string }[];
}

export function knowledgeBasePath(service: ConsoleService): string {
  return `/v1/assistants/${service.stack.assistant.assistantID}/knowledge-base`;
}

export async function readKnowledgeBase(service: ConsoleService): Promise<KnowledgeBase> {
  const answer = await call<KnowledgeBase>(service.stack.service.url, "GET", knowledgeBasePath(service), { key: service.stack.key });
  return answer.body;
}

export async function uploadAsBackend(service: ConsoleService, name: string, content: string): Promise<string> {
  const fileID = randomUUID();
  const answer = await call(service.stack.service.url, "PUT", `${knowledgeBasePath(service)}/files/${fileID}`, {
    key: service.stack.key,
    body: { name, mediaType: "text/markdown", content },
  });
  if (answer.status !== 202) {
    throw new Error(`The upload answered ${answer.status}`);
  }
  await waitFor(async () => (await readKnowledgeBase(service)).files.every((file) => file.state !== "indexing"), 1_000);
  return fileID;
}
