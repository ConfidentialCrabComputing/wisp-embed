import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createAPIKey, verifierPurpose } from "../src/apiKeys.js";
import { createAssistant } from "../src/assistants.js";
import { storedDocumentSchema } from "../src/assistantDocument.js";
import { linkConsole } from "../src/consoleLinks.js";
import { createPool, inTransaction, requestPoolOptions } from "../src/database.js";
import { uploadFile } from "../src/knowledgeFiles.js";
import { enrollmentBindingPurpose } from "../src/enrollment.js";
import { clerkOrganizationConstraint, createOrganization, isUniqueConflict, organizationBindingPurpose } from "../src/organizations.js";
import { createKeyring, deriveKey } from "../src/rootKey.js";
import {
  apiKeyScenarios,
  assistantScenarios,
  defaultModel,
  failedFileName,
  knowledgeScenarios,
} from "./consoleStateScenarios.js";

const databaseURL = requiredEnv("DATABASE_URL");
let organizationID = "";
const rootKey = Buffer.from(requiredEnv("ROOT_KEY"), "hex");
const keys = {
  verifierKey: deriveKey(rootKey, verifierPurpose),
  keyring: createKeyring(rootKey),
};
const pool = createPool(databaseURL, requestPoolOptions);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function optionalArgument(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) {
    return undefined;
  }
  return process.argv[index + 1];
}

function requiredArgument(flag: string): string {
  const index = process.argv.indexOf(flag);
  const value = process.argv[index + 1];
  if (index < 0 || !value) {
    throw new Error(`${flag} <organization-id> is required`);
  }
  return value;
}

async function seedAssistants(): Promise<string[]> {
  const assistantIDs: string[] = [];
  for (const scenario of assistantScenarios) {
    const parsed = storedDocumentSchema.parse(scenario.document);
    const stored = await createAssistant(
      pool,
      keys.keyring,
      organizationID,
      parsed,
    );
    assistantIDs.push(stored.assistantID);
    console.log(`assistant (${scenario.label}): ${stored.assistantID}`);
  }
  return assistantIDs;
}

async function seedAPIKeys(assistantIDs: string[]): Promise<void> {
  for (const scenario of apiKeyScenarios) {
    let assistantIDsInScope: string[] | null = null;
    if (scenario.assistantScope === "none") {
      assistantIDsInScope = [];
    }
    if (scenario.assistantScope === "first") {
      assistantIDsInScope = assistantIDs.slice(0, 1);
    }
    const created = await createAPIKey(pool, keys, {
      organizationID,
      name: scenario.name,
      assistantIDs: assistantIDsInScope,
    });
    console.log(`api key (${scenario.name.slice(0, 32)}): ${created.keyID}`);
    if (scenario.assistantScope === "first") {
      await pool.query(
        `UPDATE api_keys SET last_used_at = now() - interval '2 days' WHERE key_id = $1`,
        [created.keyID],
      );
    }
  }
}

async function seedKnowledge(assistantID: string): Promise<void> {
  const scope = { organizationID, assistantIDs: null };
  for (const file of knowledgeScenarios) {
    const fileID = randomUUID();
    const outcome = await uploadFile(
      pool,
      keys.keyring,
      scope,
      assistantID,
      fileID,
      file,
    );
    console.log(`knowledge (${file.name.slice(0, 32)}): ${outcome.kind}`);
    if (file.name === failedFileName) {
      await pool.query(
        `UPDATE knowledge_files SET state = 'failed' WHERE organization_id = $1 AND assistant_id = $2 AND file_id = $3`,
        [organizationID, assistantID, fileID],
      );
    }
  }
}

async function seedUsage(assistantIDs: string[]): Promise<void> {
  const amounts = [
    { input: 412_982, output: 9_136 },
    { input: 4_000_000, output: 900_000 },
    { input: 1, output: 0 },
  ];
  for (const [index, amount] of amounts.entries()) {
    const assistantID = assistantIDs[index];
    if (!assistantID) {
      continue;
    }
    await pool.query(
      `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated)
       VALUES ($1, 'turn', 0, $2, $3, $4, $5, $6, 0, $7, false)`,
      [
        randomUUID(),
        organizationID,
        assistantID,
        randomBytes(32),
        defaultModel,
        amount.input,
        amount.output,
      ],
    );
  }
}

async function resolveOrganization(): Promise<string> {
  const clerkOrganizationID = optionalArgument("--clerk-organization-id");
  if (!clerkOrganizationID) {
    return requiredArgument("--organization");
  }
  const issuer = requiredArgument("--clerk-issuer");
  const memberUserID = requiredArgument("--clerk-member-user-id");
  const enrollmentKey = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
  const created = await createOrganization(
    pool,
    { keyring: keys.keyring, enrollmentBindingKey: deriveKey(rootKey, enrollmentBindingPurpose) },
    {
      name: "Wisp Review Linked",
      monthlyTokenLimit: 5_000_000,
      enrollmentPublicKey: Buffer.from(enrollmentKey.x ?? "", "base64url"),
    },
  );
  if (created === "enrollmentKeyInUse") {
    throw new Error("This enrollment key is already in use");
  }
  try {
    await inTransaction(pool, (client) =>
      linkConsole(client, keys.keyring, { issuer, bindingKey: deriveKey(rootKey, organizationBindingPurpose) }, created.organizationID, { clerkOrganizationID, memberUserID }),
    );
  } catch (error) {
    if (isUniqueConflict(error, clerkOrganizationConstraint)) {
      throw new Error("This Clerk organization is already linked", { cause: error });
    }
    throw error;
  }
  console.log(`organization created and linked: ${created.organizationID}`);
  return created.organizationID;
}

async function main(): Promise<void> {
  try {
    organizationID = await resolveOrganization();
    const assistantIDs = await seedAssistants();
    await seedAPIKeys(assistantIDs);
    const first = assistantIDs[0];
    if (first) {
      await seedKnowledge(first);
    }
    await seedUsage(assistantIDs);
  } finally {
    await pool.end();
  }
}

await main();
