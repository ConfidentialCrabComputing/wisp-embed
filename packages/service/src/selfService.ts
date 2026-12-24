import { createHmac } from "node:crypto";
import { activationMessage, keyTakeoverMessage } from "@usewisp/embed-protocol/selfService";
import type { ActivationRequest, KeyTakeoverRequest } from "@usewisp/embed-protocol/selfService";
import type pg from "pg";
import { linkConsole } from "./consoleLinks.js";
import type { ConsoleLinkKeys } from "./consoleLinks.js";
import type { Queryable } from "./database.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { clerkOrganizationConstraint, enrollmentKeyConstraint, isUniqueConflict } from "./organizations.js";
import { countPasskeys } from "./passkeyStore.js";
import { lengthPrefixed } from "./rootKey.js";
import { enrollmentBinding, requestIDBytes, signerBinding, withSignedRequest } from "./signedRequests.js";
import type { SignedOutcome } from "./signedRequests.js";

export const maxOrganizationsPerPerson = 3;
export const maxActivationsPerHour = 20;
const activationLockID = 4711_2129;

function personHash(settings: Pick<MemberAuthSettings, "issuer" | "bindingKey">, userID: string): Buffer {
  return createHmac("sha256", settings.bindingKey).update(lengthPrefixed(["self-service-person", "v1", settings.issuer, userID])).digest();
}

export type ActivationRefusal = "passkeyNeeded" | "organizationAlreadyApproved" | "tooManySelfServiceOrganizations" | "selfServiceBusy" | "clerkOrganizationAlreadyLinked";

export type Activation = SignedOutcome<ActivationRefusal | { monthlyTokenLimit: number }>;

async function refusalFor(db: Queryable, organizationID: string, person: Buffer): Promise<ActivationRefusal | undefined> {
  if ((await countPasskeys(db, organizationID)) === 0) {
    return "passkeyNeeded";
  }
  await db.query("SELECT pg_advisory_xact_lock($1)", [activationLockID]);
  const { rows } = await db.query<{ own: number; recent: number }>(
    `SELECT count(*) FILTER (WHERE activated_by = $1 AND self_service)::int AS own,
            count(*) FILTER (WHERE approved_at > now() - interval '1 hour')::int AS recent
       FROM organizations WHERE activated_by IS NOT NULL`,
    [person],
  );
  const [counted] = rows;
  if ((counted?.own ?? 0) >= maxOrganizationsPerPerson) {
    return "tooManySelfServiceOrganizations";
  }
  if ((counted?.recent ?? 0) >= maxActivationsPerHour) {
    return "selfServiceBusy";
  }
  return undefined;
}

/*
 * Starts a requested Organization without an Operator, with a small monthly
 * token limit. The new enrollment key signs for the Clerk Organization and
 * the person that the Console token names, which the caller compared, so
 * neither of them is enough alone. One
 * transaction links the Console, approves the person and deletes the first
 * API key, whose secret nobody kept. From then on only the passkey signs for
 * the Organization, until the person takes their own keys, except that the
 * browser that made the keys can finish connecting a shop within minutes. An
 * activation sent again by the same person in that time gets the same answer.
 */
export async function activateSelfService(pool: pg.Pool, keys: ConsoleLinkKeys, settings: MemberAuthSettings, monthlyTokenLimit: number, request: ActivationRequest): Promise<Activation> {
  const { organizationID, clerkOrganizationID, memberUserID } = request;
  const activatedBy = personHash(settings, memberUserID);
  const message = activationMessage(organizationID, requestIDBytes(request), request.timestamp, request);
  try {
    return await withSignedRequest(pool, keys.enrollmentBindingKey, { request, signer: "enrollment", message, lock: "FOR UPDATE", allowPending: true, allowSetupKey: true }, async (client) => {
      const { rows } = await client.query<{ approved: boolean; activated_by: Buffer | null; clerk_organization_id: string | null; monthly_token_limit: string }>(
        "SELECT approved_at IS NOT NULL AS approved, activated_by, clerk_organization_id, monthly_token_limit FROM organizations WHERE organization_id = $1",
        [organizationID],
      );
      const [row] = rows;
      if (row?.approved && row.activated_by?.equals(activatedBy) && row.clerk_organization_id === clerkOrganizationID) {
        return { monthlyTokenLimit: Number(row.monthly_token_limit) };
      }
      if (row?.approved) {
        return "organizationAlreadyApproved" as const;
      }
      const refusal = await refusalFor(client, organizationID, activatedBy);
      if (refusal) {
        return refusal;
      }
      await linkConsole(client, keys.keyring, settings, organizationID, { clerkOrganizationID, memberUserID });
      await client.query("DELETE FROM api_keys WHERE organization_id = $1", [organizationID]);
      await client.query(
        "UPDATE organizations SET approved_at = now(), monthly_token_limit = $2, self_service = true, passkey_owned = true, activated_by = $3, init_key_id = NULL WHERE organization_id = $1",
        [organizationID, monthlyTokenLimit, activatedBy],
      );
      return { monthlyTokenLimit };
    });
  } catch (error) {
    if (isUniqueConflict(error, clerkOrganizationConstraint)) {
      return "clerkOrganizationAlreadyLinked";
    }
    throw error;
  }
}

export type KeyTakeover = SignedOutcome<"taken" | "keysAlreadyHeld" | "enrollmentKeyInUse">;

/*
 * Gives an Organization that only its passkeys prove its own enrollment and
 * recovery keys, once. A passkey signs for both public keys. Afterwards the
 * passkeys sign everyday requests only, as in every other Organization. The
 * same keys sent again after a lost answer are accepted.
 */
export async function takeKeys(pool: pg.Pool, keys: ConsoleLinkKeys, request: KeyTakeoverRequest): Promise<KeyTakeover> {
  const { organizationID } = request;
  const message = keyTakeoverMessage(organizationID, requestIDBytes(request), request.timestamp, request);
  const [enrollment, recovery] = [Buffer.from(request.enrollmentPublicKey, "base64url"), Buffer.from(request.recoveryPublicKey, "base64url")];
  try {
    return await withSignedRequest(pool, keys.enrollmentBindingKey, { request, signer: "operational", message, lock: "FOR UPDATE", passkeys: keys.passkeys }, async (client) => {
      const { rows } = await client.query<{ passkey_owned: boolean; enrollment_public_key: Buffer | null; recovery_public_key: Buffer | null }>(
        "SELECT passkey_owned, enrollment_public_key, recovery_public_key FROM organizations WHERE organization_id = $1",
        [organizationID],
      );
      const [row] = rows;
      if (!row?.passkey_owned) {
        if (row?.enrollment_public_key?.equals(enrollment) && row.recovery_public_key?.equals(recovery)) {
          return "taken" as const;
        }
        return "keysAlreadyHeld" as const;
      }
      await client.query(
        "UPDATE organizations SET enrollment_public_key = $2, enrollment_binding = $3, recovery_public_key = $4, recovery_binding = $5, passkey_owned = false WHERE organization_id = $1",
        [organizationID, enrollment, enrollmentBinding(keys.enrollmentBindingKey, organizationID, enrollment), recovery, signerBinding(keys.enrollmentBindingKey, "recovery", organizationID, recovery)],
      );
      return "taken" as const;
    });
  } catch (error) {
    if (isUniqueConflict(error, enrollmentKeyConstraint)) {
      return "enrollmentKeyInUse";
    }
    throw error;
  }
}

export async function requestHigherLimit(db: Queryable, organizationID: string): Promise<boolean> {
  const { rowCount } = await db.query("UPDATE organizations SET limit_requested_at = coalesce(limit_requested_at, now()) WHERE organization_id = $1 AND self_service", [organizationID]);
  return rowCount === 1;
}
