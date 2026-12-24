import { activationMessage, activationPath, selfServicePath, selfServiceSchema } from "@usewisp/embed-protocol/selfService";
import { createChannel } from "@usewisp/embed-sdk/channel";
import { createManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useState } from "react";
import { generateAPIKeySecret, generateEnrollmentKey } from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { send } from "./managementAPI.js";
import type { Outcome } from "./managementAPI.js";
import { signedFailureMessage, uncertainResult } from "./signedMessages.js";
import { registerPasskey } from "./signedPasskeys.js";
import { requestOrganization, signedFields } from "./signedRequests.js";
import type { KeySigning, SignedConnection, SignedOutcome } from "./signedRequests.js";

export interface SelfServiceOffer {
  isReading: boolean;
  /** What a new Organization may use in a month, or none when each one waits for Wisp. */
  monthlyTokenLimit?: number;
}

async function readOffer({ serviceURL, verification, fetch }: SignedConnection): Promise<number | undefined> {
  const channel = createChannel({ serviceURL, verification, fetch });
  try {
    const answer = await channel.request({ method: "GET", path: selfServicePath, headers: {} });
    if (!(answer instanceof Response) || !answer.ok) {
      return undefined;
    }
    return selfServiceSchema.safeParse(await answer.json()).data?.monthlyTokenLimit;
  } catch {
    return undefined;
  } finally {
    channel.close();
  }
}

/** Whether a person can start alone, asked only while wanted. A service that does not answer counts as one where they cannot. */
export function useSelfServiceOffer(connection: SignedConnection, isWanted: boolean): SelfServiceOffer {
  const [offer, setOffer] = useState<SelfServiceOffer>({ isReading: true });
  useEffect(() => {
    if (!isWanted) {
      return;
    }
    let live = true;
    void readOffer(connection).then((monthlyTokenLimit) => {
      if (live) {
        setOffer({ isReading: false, monthlyTokenLimit });
      }
    });
    return () => {
      live = false;
    };
  }, [connection.serviceURL, isWanted]);
  return offer;
}

const devices: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Macintosh/, "Mac"],
  [/Windows/, "Windows computer"],
];

export function deviceName(agent: string): string {
  return devices.find(([pattern]) => pattern.test(agent))?.[1] ?? "This device";
}

/** What a first try already did, so that a second one goes on with the same keys. */
export interface Attempt {
  name?: string;
  keys?: { enrollment: GeneratedKey; recovery: GeneratedKey; apiKeySecret: string };
  clerkOrganizationID?: string;
  organizationID?: string;
  hasPasskey?: true;
}

export interface Started {
  clerkOrganizationID: string;
  signing: KeySigning;
}

export interface StartSettings {
  connection: SignedConnection;
  name: string;
  memberUserID: string;
  clerkOrganization: (name: string) => Promise<string>;
  /** Makes it the open one: Clerk gives a Console token for the open Organization only. */
  openClerkOrganization: (clerkOrganizationID: string) => Promise<void>;
  getCredential: (clerkOrganizationID: string) => Promise<string>;
}

const activationRefusals: Record<string, string> = {
  tooManySelfServiceOrganizations: "You already started 3 companies at Wisp by yourself. Open one of them, or use key files: Wisp then checks this one by hand.",
  selfServiceBusy: "Many companies are starting right now. Try again in an hour, or use key files: Wisp then checks yours by hand.",
  clerkOrganizationAlreadyLinked: "This company is set up already. Reload this page.",
};

function startedValue<T>(outcome: SignedOutcome<T>): T {
  if (outcome.kind === "ok") {
    return outcome.value;
  }
  if (outcome.kind === "refused" && outcome.error === "passkeyNotUsed") {
    throw new Error("Your device did not confirm. Nothing is lost: press again, then use your fingerprint, your face or the code of the device.");
  }
  throw new Error(signedFailureMessage(outcome));
}

function activated(outcome: Outcome<unknown>): void {
  if (outcome.kind === "ok") {
    return;
  }
  if (outcome.kind === "refused") {
    throw new Error(activationRefusals[outcome.error] ?? signedFailureMessage({ kind: "refused", httpStatus: outcome.status, error: outcome.error }));
  }
  throw new Error(uncertainResult);
}

async function activate(settings: StartSettings, clerkOrganizationID: string, signing: KeySigning): Promise<void> {
  const { connection } = settings;
  const person = { clerkOrganizationID, memberUserID: settings.memberUserID };
  const fields = await signedFields(signing.signer, signing.organizationID, (organizationID, requestID, timestamp) => activationMessage(organizationID, requestID, timestamp, person));
  const client = createManagementClient({ serviceURL: connection.serviceURL, verification: connection.verification, fetch: connection.fetch, getCredential: () => settings.getCredential(clerkOrganizationID) });
  try {
    activated(await send(client, { method: "POST", path: activationPath, body: { ...fields, ...person } }, () => undefined));
  } finally {
    client.close();
  }
}

/*
 * Starts an Organization with one passkey and no file. The browser makes the
 * enrollment and the recovery key, uses the first one until the caller drops
 * it, and stores neither: the passkey is what proves ownership from then on.
 * The Clerk Organization is linked by the last step only, so a person who
 * leaves before it can start again. What they left waits for an approval
 * that nobody gives, and the service removes it after 30 days.
 */
export async function startOrganization(settings: StartSettings, known: Attempt, keep: (attempt: Attempt) => void): Promise<Started> {
  const { connection, name } = settings;
  let attempt: Attempt = { name };
  if (known.name === name) {
    attempt = known;
  }
  const remember = (step: Attempt) => {
    attempt = { ...attempt, ...step };
    keep(attempt);
  };
  remember({ clerkOrganizationID: attempt.clerkOrganizationID ?? known.clerkOrganizationID ?? (await settings.clerkOrganization(name)) });
  const keys = attempt.keys ?? { enrollment: await generateEnrollmentKey(), recovery: await generateEnrollmentKey(), apiKeySecret: generateAPIKeySecret() };
  remember({ keys });
  if (!attempt.organizationID) {
    const requested = startedValue(await requestOrganization(connection, { name, enrollment: keys.enrollment, recoveryPublicKey: keys.recovery.publicKey, apiKeySecret: keys.apiKeySecret }));
    remember({ organizationID: requested.organizationID });
  }
  const { publicKey, privateKey, sign } = keys.enrollment;
  const signing: KeySigning = { connection, organizationID: attempt.organizationID ?? "", signer: { kind: "key", publicKey, privateKey, sign } };
  if (!attempt.hasPasskey) {
    startedValue(await registerPasskey(signing, deviceName(navigator.userAgent), []));
    remember({ hasPasskey: true });
  }
  const clerkOrganizationID = attempt.clerkOrganizationID ?? "";
  await settings.openClerkOrganization(clerkOrganizationID);
  await activate(settings, clerkOrganizationID, signing);
  return { clerkOrganizationID, signing };
}
