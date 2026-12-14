import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

type CBOR = number | string | Uint8Array | CBOR[] | Map<number | string, CBOR>;

function head(major: number, length: number): Buffer {
  if (length < 24) {
    return Buffer.from([(major << 5) | length]);
  }
  if (length < 256) {
    return Buffer.from([(major << 5) | 24, length]);
  }
  const bytes = Buffer.alloc(3);
  bytes[0] = (major << 5) | 25;
  bytes.writeUInt16BE(length, 1);
  return bytes;
}

function cbor(value: CBOR): Buffer {
  if (typeof value === "number") {
    if (value < 0) {
      return head(1, -1 - value);
    }
    return head(0, value);
  }
  if (typeof value === "string") {
    const text = Buffer.from(value, "utf8");
    return Buffer.concat([head(3, text.length), text]);
  }
  if (ArrayBuffer.isView(value)) {
    return Buffer.concat([head(2, value.length), value]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  }
  return Buffer.concat([
    head(5, value.size),
    ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item)]),
  ]);
}

const flags = {
  userPresent: 0x01,
  userVerified: 0x04,
  backupEligible: 0x08,
  backedUp: 0x10,
  attested: 0x40,
};

export interface Ceremony {
  challenge: Uint8Array;
  rpID: string;
  origin: string;
}

export interface Overrides {
  clientData?: Record<string, unknown>;
  flags?: number;
  rpID?: string;
  counter?: number;
}

export interface SoftAuthenticator {
  credentialID: string;
  register: (
    ceremony: Ceremony,
    overrides?: Overrides,
  ) => {
    credentialID: string;
    attestationObject: string;
    clientDataJSON: string;
    transports: "internal"[];
  };
  assert: (
    ceremony: Ceremony & { userHandle?: string },
    overrides?: Overrides,
  ) => {
    credentialID: string;
    authenticatorData: string;
    clientDataJSON: string;
    signature: string;
    userHandle?: string;
  };
}

function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function coseKey(algorithm: -7 | -8, publicKey: KeyObject): Map<number, CBOR> {
  const jwk = publicKey.export({ format: "jwk" });
  if (algorithm === -8) {
    return new Map<number, CBOR>([
      [1, 1],
      [3, -8],
      [-1, 6],
      [-2, Buffer.from(String(jwk.x), "base64url")],
    ]);
  }
  return new Map<number, CBOR>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, Buffer.from(String(jwk.x), "base64url")],
    [-3, Buffer.from(String(jwk.y), "base64url")],
  ]);
}

function clientData(
  type: string,
  ceremony: Ceremony,
  overrides: Overrides,
): Buffer {
  return Buffer.from(
    JSON.stringify({
      type,
      challenge: b64u(ceremony.challenge),
      origin: ceremony.origin,
      crossOrigin: false,
      ...overrides.clientData,
    }),
    "utf8",
  );
}

function counterBytes(counter: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(counter);
  return bytes;
}

/*
 * A WebAuthn authenticator in memory for tests: it makes "none" attestations
 * and assertions as a browser returns them, with ES256 or EdDSA. A synced
 * passkey reports counter 0 and the backup flags; a device-bound one counts.
 */
export function createSoftAuthenticator(
  options: { algorithm?: -7 | -8; synced?: boolean } = {},
): SoftAuthenticator {
  const algorithm = options.algorithm ?? -7;
  let pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  if (algorithm === -8) {
    pair = generateKeyPairSync("ed25519");
  }
  const credentialID = randomBytes(16);
  const synced = options.synced ?? true;
  let counter = 0;
  let baseFlags = flags.userPresent | flags.userVerified;
  if (synced) {
    baseFlags |= flags.backupEligible | flags.backedUp;
  }

  function authenticatorData(
    rpID: string,
    flagByte: number,
    count: number,
    attested: Buffer,
  ): Buffer {
    return Buffer.concat([
      createHash("sha256").update(rpID).digest(),
      Buffer.from([flagByte]),
      counterBytes(count),
      attested,
    ]);
  }

  return {
    credentialID: b64u(credentialID),
    register: (ceremony, overrides = {}) => {
      const attested = Buffer.concat([
        Buffer.alloc(16),
        Buffer.from([0, credentialID.length]),
        credentialID,
        cbor(coseKey(algorithm, pair.publicKey)),
      ]);
      const authData = authenticatorData(
        overrides.rpID ?? ceremony.rpID,
        (overrides.flags ?? baseFlags) | flags.attested,
        0,
        attested,
      );
      const attestationObject = cbor(
        new Map<string, CBOR>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      return {
        credentialID: b64u(credentialID),
        attestationObject: b64u(attestationObject),
        clientDataJSON: b64u(
          clientData("webauthn.create", ceremony, overrides),
        ),
        transports: ["internal"],
      };
    },
    assert: (ceremony, overrides = {}) => {
      if (!synced) {
        counter += 1;
      }
      const authData = authenticatorData(
        overrides.rpID ?? ceremony.rpID,
        overrides.flags ?? baseFlags,
        overrides.counter ?? counter,
        Buffer.alloc(0),
      );
      const data = clientData("webauthn.get", ceremony, overrides);
      const signed = Buffer.concat([
        authData,
        createHash("sha256").update(data).digest(),
      ]);
      let digest: string | null = "sha256";
      if (algorithm === -8) {
        digest = null;
      }
      const signature = sign(digest, signed, pair.privateKey);
      return {
        credentialID: b64u(credentialID),
        authenticatorData: b64u(authData),
        clientDataJSON: b64u(data),
        signature: b64u(signature),
        userHandle: ceremony.userHandle,
      };
    },
  };
}
