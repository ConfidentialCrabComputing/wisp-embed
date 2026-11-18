import { createHmac, hkdfSync } from "node:crypto";

const storageSalt = Buffer.from("wisp-embed/storage-keys/v1", "utf8");
const endUserHashLabel = "wisp-embed/end-user-hash/v1";
const endUserContentLabel = "wisp-embed/end-user-content/v1";
const organizationContentLabel = "wisp-embed/organization-content/v1";

export interface Keyring {
  endUserHash: (organizationID: string, endUserID: string) => Buffer;
  endUserKey: (organizationID: string, endUserHash: Buffer) => Buffer;
  organizationKey: (organizationID: string) => Buffer;
}

export function lengthPrefixed(fields: (string | Buffer)[]): Buffer {
  return Buffer.concat(
    fields.flatMap((field) => {
      const bytes = Buffer.from(field);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      return [length, bytes];
    }),
  );
}

export function deriveKey(rootKey: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", rootKey, Buffer.alloc(0), purpose, 32));
}

function storageKey(rootKey: Buffer, fields: (string | Buffer)[]): Buffer {
  return Buffer.from(hkdfSync("sha256", rootKey, storageSalt, lengthPrefixed(fields), 32));
}

export function createKeyring(rootKey: Buffer): Keyring {
  const hashKey = storageKey(rootKey, [endUserHashLabel]);
  return {
    endUserHash: (organizationID, endUserID) => createHmac("sha256", hashKey).update(lengthPrefixed([organizationID, endUserID])).digest(),
    endUserKey: (organizationID, endUserHash) => storageKey(rootKey, [endUserContentLabel, organizationID, endUserHash]),
    organizationKey: (organizationID) => storageKey(rootKey, [organizationContentLabel, organizationID]),
  };
}
