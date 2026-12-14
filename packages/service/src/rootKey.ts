import { createHmac, hkdfSync } from "node:crypto";
import { DstackClient } from "@phala/dstack-sdk";

const storageSalt = Buffer.from("wisp-embed/storage-keys/v1", "utf8");
const endUserHashLabel = "wisp-embed/end-user-hash/v1";
const usageGroupHashLabel = "wisp-embed/usage-group-hash/v1";
const endUserContentLabel = "wisp-embed/end-user-content/v1";
const organizationContentLabel = "wisp-embed/organization-content/v1";

const dstackRootKeyPath = "wisp-embed/root-key/v1";

/*
 * The production root: a key dstack derives from the application key, so
 * every image the application contract allows gets the same one. The path
 * never changes; changing it leaves all stored content unreadable.
 */
export async function dstackRootKey(client: Pick<DstackClient, "getKey"> = new DstackClient()): Promise<Buffer> {
  const { key } = await client.getKey(dstackRootKeyPath);
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error("dstack did not return a 32-byte root key");
  }
  return Buffer.from(key);
}

export async function resolveRootKey(source: Buffer | "dstack"): Promise<Buffer> {
  if (source === "dstack") {
    return dstackRootKey();
  }
  return source;
}

export interface Keyring {
  endUserHash: (organizationID: string, endUserID: string) => Buffer;
  usageGroupHash: (organizationID: string, usageGroupID: string) => Buffer;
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
  const groupHashKey = storageKey(rootKey, [usageGroupHashLabel]);
  return {
    endUserHash: (organizationID, endUserID) => createHmac("sha256", hashKey).update(lengthPrefixed([organizationID, endUserID])).digest(),
    usageGroupHash: (organizationID, usageGroupID) => createHmac("sha256", groupHashKey).update(lengthPrefixed([organizationID, usageGroupID])).digest(),
    endUserKey: (organizationID, endUserHash) => storageKey(rootKey, [endUserContentLabel, organizationID, endUserHash]),
    organizationKey: (organizationID) => storageKey(rootKey, [organizationContentLabel, organizationID]),
  };
}
