import { randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { enrollmentRequestIDBytes } from "@usewisp/embed-protocol/enrollment";
import {
  passkeyRegisteredSchema,
  passkeyRegistrationMessage,
  passkeyRemovalMessage,
  passkeyRemovalPath,
  passkeysPath,
} from "@usewisp/embed-protocol/passkeys";
import { createPasskey } from "./passkeyBrowser.js";
import {
  passkeyNotUsed,
  readBody,
  readNoContent,
  send,
  signedFields,
} from "./signedRequests.js";
import type { KeySigning, SignedOutcome } from "./signedRequests.js";

/*
 * Makes a passkey in this browser, then registers it with a request that the
 * enrollment key signs. The registration challenge is the request ID, so the
 * service ties the ceremony to this signed request. The timestamp is taken
 * after the ceremony, which can take the user longer than the time window.
 */
export async function registerPasskey(
  signing: KeySigning,
  name: string,
  registered: string[],
): Promise<SignedOutcome<{ credentialID: string }>> {
  const organizationID = signing.organizationID.toLowerCase();
  const requestID = randomBytes(enrollmentRequestIDBytes);
  const created = await createPasskey(organizationID, requestID, registered);
  if (!created) {
    return passkeyNotUsed;
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const fields = { name, ...created };
  const signature = await signing.signer.sign(
    passkeyRegistrationMessage(organizationID, requestID, timestamp, fields),
  );
  return readBody(
    await send(signing.connection, passkeysPath, {
      organizationID,
      requestID: toB64u(requestID),
      timestamp,
      signature: toB64u(signature),
      ...fields,
    }),
    [201],
    passkeyRegisteredSchema,
  );
}

export async function removePasskey(
  signing: KeySigning,
  credentialID: string,
): Promise<SignedOutcome<void>> {
  const fields = await signedFields(
    signing.signer,
    signing.organizationID,
    (organizationID, requestID, timestamp) =>
      passkeyRemovalMessage(organizationID, requestID, timestamp, credentialID),
  );
  return readNoContent(
    await send(signing.connection, passkeyRemovalPath, {
      ...fields,
      credentialID,
    }),
  );
}
