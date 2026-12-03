import { randomUUID, timingSafeEqual } from "node:crypto";
import { isWithinEnrollmentWindow } from "@usewisp/embed-protocol/enrollment";
import { organizationRequestMessage } from "@usewisp/embed-protocol/onboarding";
import type {
  OrganizationRequest,
  OrganizationRequestAnswer,
} from "@usewisp/embed-protocol/onboarding";
import type pg from "pg";
import { createAPIKey, verifierOf } from "./apiKeys.js";
import type { CredentialKeys } from "./apiKeys.js";
import { inTransaction } from "./database.js";
import type { HandshakeGate } from "./handshakeGate.js";
import type { Queryable } from "./database.js";
import { enrollmentKeyConstraint, isUniqueConflict } from "./organizations.js";
import { organizationNameData } from "./recordData.js";
import { sealText } from "./sealedBox.js";
import { signatureVerifies, signerBinding } from "./signedRequests.js";

export const maxPendingOrganizationsPerHour = 20;
export const maxRequestsPerOrganization = 10;
export interface OrganizationRequestAttempts {
  perSecond: number;
  burst: number;
  maxPendingQuotes: number;
}

export const defaultOrganizationRequestAttempts: OrganizationRequestAttempts = { perSecond: 2, burst: 10, maxPendingQuotes: 2 };
const organizationRequestLockID = 4711_2116;

export interface RequestKeys extends CredentialKeys {
  enrollmentBindingKey: Buffer;
}

export interface PublicKeys {
  enrollment: Buffer;
  recovery: Buffer;
}

export type OrganizationRequestOutcome =
  | { answer: OrganizationRequestAnswer; created: boolean }
  | "unauthenticated"
  | "requestReplayed"
  | "enrollmentKeyInUse"
  | "tooManyOrganizationRequests";

class RequestReplayed extends Error {}

async function recordRequestID(
  db: Queryable,
  requestID: string,
  organizationID: string,
): Promise<void> {
  const recorded = await db.query(
    "INSERT INTO enrollment_requests (request_id, organization_id) VALUES ($1, $2) ON CONFLICT (request_id) DO NOTHING",
    [Buffer.from(requestID, "base64url"), organizationID],
  );
  if (recorded.rowCount !== 1) {
    throw new RequestReplayed();
  }
}

/*
 * Finds the Organization that already holds the enrollment key. A request
 * sent again after a lost answer names the same Organization, its
 * recovery key and the secret of its first key, so it gets the same answer.
 * Any other use of a bound enrollment key is refused.
 */
async function earlierRequest(
  db: Queryable,
  verifierKey: Buffer,
  request: OrganizationRequest,
  publicKeys: PublicKeys,
): Promise<OrganizationRequestAnswer | "enrollmentKeyInUse" | undefined> {
  const { rows } = await db.query<{
    organization_id: string;
    recovery_public_key: Buffer | null;
    init_key_id: string | null;
  }>(
    "SELECT organization_id, recovery_public_key, init_key_id FROM organizations WHERE enrollment_public_key = $1 FOR UPDATE",
    [publicKeys.enrollment],
  );
  const row = rows[0];
  if (!row) {
    return undefined;
  }
  if (
    !row.init_key_id ||
    !row.recovery_public_key?.equals(publicKeys.recovery)
  ) {
    return "enrollmentKeyInUse";
  }
  const keys = await db.query<{ verifier: Buffer }>(
    "SELECT verifier FROM api_keys WHERE organization_id = $1 AND key_id = $2 AND verifier IS NOT NULL AND assistant_ids IS NULL",
    [row.organization_id, row.init_key_id],
  );
  const stored = keys.rows[0]?.verifier;
  const expected = verifierOf(
    verifierKey,
    {
      keyID: row.init_key_id,
      organizationID: row.organization_id,
      assistantIDs: null,
    },
    request.apiKeySecret,
  );
  if (
    !stored ||
    stored.length !== expected.length ||
    !timingSafeEqual(stored, expected)
  ) {
    return "enrollmentKeyInUse";
  }
  return { organizationID: row.organization_id, keyID: row.init_key_id };
}

async function createPendingOrganization(
  db: Queryable,
  keys: RequestKeys,
  request: OrganizationRequest,
  publicKeys: PublicKeys,
): Promise<OrganizationRequestAnswer> {
  const organizationID = randomUUID();
  const name = sealText(
    keys.keyring.organizationKey(organizationID),
    request.name,
    organizationNameData(organizationID),
  );
  await db.query(
    `INSERT INTO organizations (organization_id, name, monthly_token_limit, enrollment_public_key, enrollment_binding, recovery_public_key, recovery_binding)
     VALUES ($1, $2, 0, $3, $4, $5, $6)`,
    [
      organizationID,
      name,
      publicKeys.enrollment,
      signerBinding(
        keys.enrollmentBindingKey,
        "enrollment",
        organizationID,
        publicKeys.enrollment,
      ),
      publicKeys.recovery,
      signerBinding(
        keys.enrollmentBindingKey,
        "recovery",
        organizationID,
        publicKeys.recovery,
      ),
    ],
  );
  const apiKey = await createAPIKey(
    db,
    keys,
    {
      organizationID,
      name: `init ${request.requestID.slice(0, 16)}`,
      assistantIDs: null,
    },
    request.apiKeySecret,
  );
  await db.query(
    "UPDATE organizations SET init_key_id = $2 WHERE organization_id = $1",
    [organizationID, apiKey.keyID],
  );
  return { organizationID, keyID: apiKey.keyID };
}

/*
 * Answers a request whose enrollment key is already bound: the same IDs for
 * a retry, within a bound on the request IDs recorded for that Organization,
 * or a refusal. Retries never take the global lock, so they cannot hold back
 * new requests.
 */
async function answerRetry(
  db: Queryable,
  verifierKey: Buffer,
  request: OrganizationRequest,
  publicKeys: PublicKeys,
): Promise<OrganizationRequestOutcome | undefined> {
  const earlier = await earlierRequest(db, verifierKey, request, publicKeys);
  if (earlier === undefined || earlier === "enrollmentKeyInUse") {
    return earlier;
  }
  const { rows } = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM enrollment_requests WHERE organization_id = $1", [earlier.organizationID]);
  if ((rows[0]?.count ?? 0) >= maxRequestsPerOrganization) {
    return "tooManyOrganizationRequests";
  }
  await recordRequestID(db, request.requestID, earlier.organizationID);
  return { answer: earlier, created: false };
}

/*
 * Creates an Organization in the state "pending approval" for a request that
 * the new enrollment key signed, with its first full-access key made from
 * the secret the customer generated. The signature is checked before any
 * lock, and a signed request then needs a token from the attempt gate, so a
 * flood of signed requests never reaches the database. A retry is answered
 * without the global lock. A new request then
 * takes one advisory lock and looks for a retry again under it, so a burst
 * cannot pass the hourly limit together and two copies of a first request
 * get the same Organization.
 */
export async function requestOrganization(
  pool: pg.Pool,
  keys: RequestKeys,
  request: OrganizationRequest,
  publicKeys: PublicKeys,
  attempts: HandshakeGate,
): Promise<OrganizationRequestOutcome> {
  const message = organizationRequestMessage(
    Uint8Array.from(Buffer.from(request.requestID, "base64url")),
    request.timestamp,
    request,
  );
  if (
    !isWithinEnrollmentWindow(
      request.timestamp,
      Math.floor(Date.now() / 1000),
    ) ||
    !signatureVerifies(publicKeys.enrollment, message, request.signature)
  ) {
    return "unauthenticated";
  }
  const admitted = attempts.admit();
  if ("retryAfter" in admitted) {
    return "tooManyOrganizationRequests";
  }
  try {
    return await inTransaction(
      pool,
      async (client): Promise<OrganizationRequestOutcome> => {
        const retried = await answerRetry(client, keys.verifierKey, request, publicKeys);
        if (retried) {
          return retried;
        }
        await client.query("SELECT pg_advisory_xact_lock($1)", [
          organizationRequestLockID,
        ]);
        const retriedUnderLock = await answerRetry(client, keys.verifierKey, request, publicKeys);
        if (retriedUnderLock) {
          return retriedUnderLock;
        }
        const { rows } = await client.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM organizations WHERE approved_at IS NULL AND created_at > now() - interval '1 hour'",
        );
        if ((rows[0]?.count ?? 0) >= maxPendingOrganizationsPerHour) {
          return "tooManyOrganizationRequests";
        }
        const answer = await createPendingOrganization(
          client,
          keys,
          request,
          publicKeys,
        );
        await recordRequestID(client, request.requestID, answer.organizationID);
        return { answer, created: true };
      },
    );
  } catch (error) {
    if (error instanceof RequestReplayed) {
      return "requestReplayed";
    }
    if (isUniqueConflict(error, enrollmentKeyConstraint)) {
      return "enrollmentKeyInUse";
    }
    throw error;
  } finally {
    admitted.release();
  }
}
