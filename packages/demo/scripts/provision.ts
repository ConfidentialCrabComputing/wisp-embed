import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createChannel } from "@usewisp/embed-sdk/channel";
import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import { linkConsole } from "@usewisp/embed-server/onboarding";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type {
  ServerClient,
  ServerRequest,
} from "@usewisp/embed-server/serverClient";
import { clientToolDefinitions } from "../src/clientTools.js";
import { promptTemplate } from "./assistantPrompt.js";

export interface Provisioned {
  organizationID: string;
  assistantID: string;
  server: ServerClient;
}

export interface ProvisionOptions {
  serviceURL: string;
  operatorToken: string;
  clerkOrganizationID: string;
  memberUserID: string;
  siteOrigin: string;
  realModel: boolean;
}

const knowledgeDirectory = new URL("../knowledge/", import.meta.url);

export function scriptedModel(realModel: boolean): string | undefined {
  if (realModel) {
    return undefined;
  }
  return "scripted-demo";
}

async function answerOf<T>(
  answer: Response | { failure: string },
  expected: number,
  what: string,
): Promise<T> {
  if (!(answer instanceof Response)) {
    throw new Error(`${what} failed: ${answer.failure}`);
  }
  if (answer.status !== expected) {
    throw new Error(
      `${what} answered HTTP ${answer.status}: ${await answer.text()}`,
    );
  }
  return (await answer.json()) as T;
}

export interface OperatorOrganization {
  name: string;
  monthlyTokenLimit: number;
  enrollmentPublicKey: string;
}

export async function createOperatorOrganization(
  serviceURL: string,
  operatorToken: string,
  organization: OperatorOrganization,
): Promise<string> {
  const channel = createChannel({ serviceURL, verification: "off" });
  try {
    const answer = await channel.request({
      method: "POST",
      path: "/v1/operator/organizations",
      headers: {
        "content-type": "application/json",
        "x-wisp-operator-token": operatorToken,
      },
      body: JSON.stringify(organization),
    });
    const created = await answerOf<{ organizationID: string }>(
      answer,
      201,
      `Creating the Organization ${organization.name}`,
    );
    return created.organizationID;
  } finally {
    channel.close();
  }
}

export async function send<T>(
  server: ServerClient,
  request: ServerRequest,
  expected: number,
  what: string,
): Promise<T> {
  return answerOf<T>(await server.request(request), expected, what);
}

/* Uploads the directory's files the Knowledge Base does not have yet (by name), then waits until all are indexed. */
export async function uploadKnowledge(
  server: ServerClient,
  assistantID: string,
  directory: URL = knowledgeDirectory,
): Promise<void> {
  const base = `/v1/assistants/${assistantID}/knowledge-base`;
  const present = await send<{ files: { name: string }[] }>(server, { method: "GET", path: base }, 200, "Reading the Knowledge Base");
  const names = new Set(present.files.map((file) => file.name));
  for (const name of readdirSync(directory).sort()) {
    if (names.has(name)) {
      continue;
    }
    const content = readFileSync(new URL(name, directory), "utf8");
    await send(
      server,
      {
        method: "PUT",
        path: `${base}/files/${randomUUID()}`,
        body: { name, mediaType: "text/markdown", content },
      },
      202,
      `Uploading ${name}`,
    );
  }
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const listed = await send<{ files: { name: string; state: string }[] }>(
      server,
      { method: "GET", path: base },
      200,
      "Reading the Knowledge Base",
    );
    const failed = listed.files.find((file) => file.state === "failed");
    if (failed) {
      throw new Error(`Indexing ${failed.name} failed`);
    }
    if (listed.files.every((file) => file.state === "indexed")) {
      return;
    }
    await sleep(500);
  }
  throw new Error("The Knowledge Base was not indexed within two minutes");
}

/*
 * Provisions the demo: the operator creates the Organization with the
 * backend's enrollment public key, the backend enrolls with its private key
 * for its first API key, and the same key links the Clerk Organization and
 * approves the named Member. Without a Member, no link is made. Then the
 * backend creates the Assistant and its Knowledge Base through the encrypted
 * channel and waits until every file is indexed.
 */
export async function provision(
  options: ProvisionOptions,
): Promise<Provisioned> {
  const pair = generateEnrollmentKeyPair();
  const organizationID = await createOperatorOrganization(
    options.serviceURL,
    options.operatorToken,
    {
      name: "Tallyfox",
      monthlyTokenLimit: 50_000_000,
      enrollmentPublicKey: pair.publicKey,
    },
  );
  const enrolled = await enroll({
    serviceURL: options.serviceURL,
    organizationID,
    privateKey: pair.privateKey,
    name: "tallyfox-backend",
    verification: "off",
  });
  if (options.memberUserID) {
    await linkConsole(
      {
        serviceURL: options.serviceURL,
        organizationID,
        privateKey: pair.privateKey,
        verification: "off",
      },
      {
        clerkOrganizationID: options.clerkOrganizationID,
        memberUserID: options.memberUserID,
      },
    );
  }
  const server = createServerClient({
    serviceURL: options.serviceURL,
    apiKey: enrolled.apiKey.key,
    verification: "off",
  });
  const document = {
    name: "Tallyfox in-app assistant",
    prompt: {
      template: promptTemplate,
      variables: ["firstName", "workspaceName"],
    },
    model: scriptedModel(options.realModel),
    limits: { tokensPerEndUserPerDay: 2_000_000, concurrentTurnsPerEndUser: 2 },
    retentionMinutes: 60 * 24 * 30,
    allowedOrigins: [options.siteOrigin],
    dictation: options.realModel,
    clientTools: clientToolDefinitions,
  };
  const assistant = await send<{ assistantID: string }>(
    server,
    { method: "POST", path: "/v1/assistants", body: document },
    201,
    "Creating the Assistant",
  );
  await uploadKnowledge(server, assistant.assistantID);
  return { organizationID, assistantID: assistant.assistantID, server };
}
