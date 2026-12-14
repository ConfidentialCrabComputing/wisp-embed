import { vi } from "vitest";
import type { Mock } from "vitest";
import { createSoftAuthenticator } from "../../service/tests/helpers/softAuthenticator.js";
import type { SoftAuthenticator } from "../../service/tests/helpers/softAuthenticator.js";

export const webAuthnOrigin = "https://console.example";
export const webAuthnRPID = "console.example";

function buffer(text: string): ArrayBuffer {
  const bytes = Buffer.from(text, "base64url");
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

class FakeCredential {
  constructor(
    readonly rawId: ArrayBuffer,
    readonly response: object,
  ) {}
}

export interface FakeWebAuthn {
  authenticator: SoftAuthenticator;
  get: Mock<(request: CredentialRequestOptions) => Promise<object>>;
  create: Mock<(request: CredentialCreationOptions) => Promise<object>>;
}

/*
 * Puts a WebAuthn browser API backed by an in-memory authenticator on the
 * jsdom window. The user handle of an assertion is the user ID that create
 * received, or the given one for a passkey made elsewhere.
 */
export function installWebAuthn(options: { userHandle?: string; refuse?: boolean; authenticator?: SoftAuthenticator } = {}): FakeWebAuthn {
  const authenticator = options.authenticator ?? createSoftAuthenticator();
  let userHandle = options.userHandle;
  const get = vi.fn(async (request: CredentialRequestOptions): Promise<object> => {
    if (options.refuse) {
      throw new DOMException("cancelled", "NotAllowedError");
    }
    const challenge = new Uint8Array(request.publicKey?.challenge as ArrayBuffer);
    const assertion = authenticator.assert({ challenge, rpID: webAuthnRPID, origin: webAuthnOrigin, userHandle });
    return new FakeCredential(buffer(assertion.credentialID), {
      authenticatorData: buffer(assertion.authenticatorData),
      clientDataJSON: buffer(assertion.clientDataJSON),
      signature: buffer(assertion.signature),
      userHandle: (assertion.userHandle && buffer(assertion.userHandle)) || null,
    });
  });
  const create = vi.fn(async (request: CredentialCreationOptions): Promise<object> => {
    const publicKey = request.publicKey;
    userHandle = Buffer.from(publicKey?.user.id as Uint8Array).toString("base64url");
    const registration = authenticator.register({
      challenge: new Uint8Array(publicKey?.challenge as ArrayBuffer),
      rpID: webAuthnRPID,
      origin: webAuthnOrigin,
    });
    return new FakeCredential(buffer(registration.credentialID), {
      attestationObject: buffer(registration.attestationObject),
      clientDataJSON: buffer(registration.clientDataJSON),
      getTransports: () => registration.transports,
    });
  });
  vi.stubGlobal("PublicKeyCredential", FakeCredential);
  Object.defineProperty(navigator, "credentials", { value: { get, create }, configurable: true });
  return { authenticator, get, create };
}

export function uninstallWebAuthn(): void {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "credentials", { value: undefined, configurable: true });
}
