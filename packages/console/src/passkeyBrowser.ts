import { fromB64u, toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import type { PasskeyAssertion } from "@usewisp/embed-protocol/enrollment";
import {
  passkeyAlgorithms,
  passkeyChallenge,
  passkeyUserID,
} from "@usewisp/embed-protocol/passkeys";
import type { PasskeyRegistrationRequest } from "@usewisp/embed-protocol/passkeys";

export interface PasskeySigner {
  kind: "passkey";
  assert: (message: Bytes) => Promise<PasskeyAssertion | undefined>;
}

type Created = Pick<
  PasskeyRegistrationRequest,
  "credentialID" | "attestationObject" | "clientDataJSON" | "transports"
>;

const transports = new Set(["ble", "hybrid", "internal", "nfc", "usb"]);

export function passkeysSupported(): boolean {
  return (
    typeof window.PublicKeyCredential === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

function bytesOf(buffer: ArrayBuffer): Bytes {
  return new Uint8Array(buffer);
}

/*
 * Asks the browser for an assertion of one of this site's passkeys over the
 * SHA-256 of the message. The passkey is discoverable, so the browser offers
 * the passkeys it holds for this site. A cancelled prompt gives undefined.
 */
export function passkeySigner(): PasskeySigner {
  return {
    kind: "passkey",
    assert: async (message) => {
      try {
        const credential = await navigator.credentials.get({
          publicKey: {
            challenge: await passkeyChallenge(message),
            userVerification: "required",
            allowCredentials: [],
          },
        });
        if (!(credential instanceof PublicKeyCredential)) {
          return undefined;
        }
        const response = credential.response as AuthenticatorAssertionResponse;
        const assertion: PasskeyAssertion = {
          credentialID: toB64u(bytesOf(credential.rawId)),
          authenticatorData: toB64u(bytesOf(response.authenticatorData)),
          clientDataJSON: toB64u(bytesOf(response.clientDataJSON)),
          signature: toB64u(bytesOf(response.signature)),
        };
        if (response.userHandle) {
          assertion.userHandle = toB64u(bytesOf(response.userHandle));
        }
        return assertion;
      } catch {
        return undefined;
      }
    },
  };
}

/*
 * Makes a discoverable passkey for this Organization, bound to this site.
 * The challenge is the request ID of the registration that the enrollment key
 * signs next. The account shows the Organization ID, never its name. The
 * registered passkeys are excluded, so the authenticator does not replace one
 * of them under the same account.
 */
export async function createPasskey(
  organizationID: string,
  challenge: Bytes,
  registered: string[],
): Promise<Created | undefined> {
  try {
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { name: "Wisp Embed" },
        user: {
          id: passkeyUserID(organizationID),
          name: `Wisp ${organizationID}`,
          displayName: `Wisp Organization ${organizationID.slice(0, 8)}`,
        },
        pubKeyCredParams: passkeyAlgorithms.map((alg) => ({
          type: "public-key" as const,
          alg,
        })),
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
        attestation: "none",
        excludeCredentials: registered.map((credentialID) => ({
          type: "public-key" as const,
          id: fromB64u(credentialID) ?? new Uint8Array(0),
        })),
      },
    });
    if (!(credential instanceof PublicKeyCredential)) {
      return undefined;
    }
    const response = credential.response as AuthenticatorAttestationResponse;
    const reported = response.getTransports?.() ?? [];
    return {
      credentialID: toB64u(bytesOf(credential.rawId)),
      attestationObject: toB64u(bytesOf(response.attestationObject)),
      clientDataJSON: toB64u(bytesOf(response.clientDataJSON)),
      transports: reported.filter(
        (transport): transport is Created["transports"][number] =>
          transports.has(transport),
      ),
    };
  } catch {
    return undefined;
  }
}
