import {
  consoleLinkMessage,
  memberDecisionMessage,
} from "@usewisp/embed-protocol/onboarding";
import type {
  ConsoleLinkRequest,
  MemberDecisionRequest,
} from "@usewisp/embed-protocol/onboarding";
import type pg from "pg";
import { approveMember, removeMember } from "./approvedMembers.js";
import type { Queryable } from "./database.js";
import { organizationBinding } from "./memberTokens.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import {
  clerkOrganizationConstraint,
  clerkOrganizationOf,
  isUniqueConflict,
} from "./organizations.js";
import type { PasskeySettings } from "./passkeyStore.js";
import type { Keyring } from "./rootKey.js";
import { requestIDBytes, withSignedRequest } from "./signedRequests.js";
import type { SignedOutcome } from "./signedRequests.js";

type LinkSettings = Pick<MemberAuthSettings, "issuer" | "bindingKey">;

export interface ConsoleLinkKeys {
  keyring: Keyring;
  enrollmentBindingKey: Buffer;
  passkeys: PasskeySettings | undefined;
}

/*
 * Links the Clerk Organization and makes the named Member its only approved
 * Member. Members approved for an earlier link are deleted, so a new link
 * never carries access over to people the enrollment key holder did not name.
 */
export async function linkConsole(
  db: Queryable,
  keyring: Keyring,
  settings: LinkSettings,
  organizationID: string,
  link: Pick<ConsoleLinkRequest, "clerkOrganizationID" | "memberUserID">,
): Promise<void> {
  await db.query(
    "UPDATE organizations SET clerk_organization_id = $2, clerk_binding = $3 WHERE organization_id = $1",
    [
      organizationID,
      link.clerkOrganizationID,
      organizationBinding(
        settings.bindingKey,
        settings.issuer,
        link.clerkOrganizationID,
        organizationID,
      ),
    ],
  );
  await db.query("DELETE FROM approved_members WHERE organization_id = $1", [
    organizationID,
  ]);
  await approveMember(db, keyring, settings, organizationID, link.memberUserID);
}

export async function linkConsoleFor(
  pool: pg.Pool,
  keys: ConsoleLinkKeys,
  settings: LinkSettings,
  request: ConsoleLinkRequest,
): Promise<SignedOutcome<"linked"> | "clerkOrganizationAlreadyLinked"> {
  const { organizationID } = request;
  const message = consoleLinkMessage(
    organizationID,
    requestIDBytes(request),
    request.timestamp,
    request,
  );
  try {
    return await withSignedRequest(
      pool,
      keys.enrollmentBindingKey,
      { request, signer: "operational", message, lock: "FOR UPDATE", allowPending: true, passkeys: keys.passkeys },
      async (client) => {
        await linkConsole(
          client,
          keys.keyring,
          settings,
          organizationID,
          request,
        );
        return "linked" as const;
      },
    );
  } catch (error) {
    if (isUniqueConflict(error, clerkOrganizationConstraint)) {
      return "clerkOrganizationAlreadyLinked";
    }
    throw error;
  }
}

export type MemberDecision = SignedOutcome<
  "decided" | "memberNotFound" | "clerkOrganizationNotLinked"
>;

export async function decideMember(
  pool: pg.Pool,
  keys: ConsoleLinkKeys,
  settings: LinkSettings,
  request: MemberDecisionRequest,
): Promise<MemberDecision> {
  const { organizationID } = request;
  const message = memberDecisionMessage(
    organizationID,
    requestIDBytes(request),
    request.timestamp,
    request,
  );
  return withSignedRequest(
    pool,
    keys.enrollmentBindingKey,
    { request, signer: "operational", message, lock: "FOR NO KEY UPDATE", passkeys: keys.passkeys },
    async (client) => {
      if (!(await clerkOrganizationOf(client, organizationID, settings))) {
        return "clerkOrganizationNotLinked";
      }
      if (request.decision === "approve") {
        await approveMember(
          client,
          keys.keyring,
          settings,
          organizationID,
          request.memberUserID,
        );
        return "decided";
      }
      if (
        await removeMember(
          client,
          settings,
          organizationID,
          request.memberUserID,
        )
      ) {
        return "decided";
      }
      return "memberNotFound";
    },
  );
}
