import {
  passkeyListMessage,
  passkeyListPath,
  passkeyListSchema,
  passkeyRemovalMessage,
  passkeyRemovalPath,
} from "@usewisp/embed-protocol/passkeys";
import type { Passkey } from "@usewisp/embed-protocol/passkeys";
import { expect, expectNoContent, send, signed } from "./signedRequests.js";
import type { SignerOptions } from "./signedRequests.js";

export async function listPasskeys(options: SignerOptions): Promise<Passkey[]> {
  const fields = signed(options, (requestID, timestamp) =>
    passkeyListMessage(options.organizationID.toLowerCase(), requestID, timestamp),
  );
  const listed = await expect(await send(options, passkeyListPath, fields), 200, passkeyListSchema);
  return listed.passkeys;
}

export async function removePasskey(options: SignerOptions, credentialID: string): Promise<void> {
  const fields = signed(options, (requestID, timestamp) =>
    passkeyRemovalMessage(options.organizationID.toLowerCase(), requestID, timestamp, credentialID),
  );
  await expectNoContent(await send(options, passkeyRemovalPath, { ...fields, credentialID }));
}
