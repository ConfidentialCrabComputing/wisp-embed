import { totalmem } from "node:os";

export interface RealtimeMemory {
  admitLive: (organizationID: string, key: string, bytes: number) => boolean;
  keepResult: (key: string, bytes: number) => void;
  release: (key: string) => void;
}

interface Charge {
  organizationID: string;
  bytes: number;
  live: boolean;
}

const shareOfMemory = 1 / 4;

const partOfShare = 1 / 8;

export function machineMemory(): number {
  const constrained = process.constrainedMemory();
  if (constrained > 0 && constrained < totalmem()) {
    return constrained;
  }
  return totalmem();
}

/*
 * Realtime dictation's share of the machine's memory: live dictations at
 * their worst case and kept final texts at their size, one Organization at
 * most an eighth of the share. A live dictation is never dropped; to admit
 * one, the Organization's own oldest kept texts go first while it is over its
 * part, then, while the share is full, the oldest of the Organization that
 * holds the most. onEvict drops a kept text the moment its charge goes.
 */
export function createRealtimeMemory(totalBytes: number, onEvict: (key: string) => void): RealtimeMemory {
  const share = Math.floor(totalBytes * shareOfMemory);
  const part = Math.floor(share * partOfShare);
  const charges = new Map<string, Charge>();
  const heldByOrganization = new Map<string, number>();
  let heldInAll = 0;

  const heldBy = (organizationID: string) => heldByOrganization.get(organizationID) ?? 0;

  const add = (key: string, charge: Charge) => {
    charges.set(key, charge);
    heldByOrganization.set(charge.organizationID, heldBy(charge.organizationID) + charge.bytes);
    heldInAll += charge.bytes;
  };

  const remove = (key: string) => {
    const charge = charges.get(key);
    if (!charge) {
      return undefined;
    }
    charges.delete(key);
    const left = heldBy(charge.organizationID) - charge.bytes;
    if (left === 0) {
      heldByOrganization.delete(charge.organizationID);
    } else {
      heldByOrganization.set(charge.organizationID, left);
    }
    heldInAll -= charge.bytes;
    return charge;
  };

  const evictOldest = (organizationID: string) => {
    for (const [key, charge] of charges) {
      if (charge.organizationID === organizationID && !charge.live) {
        remove(key);
        onEvict(key);
        return true;
      }
    }
    return false;
  };

  const largestHolder = () => {
    let largest: string | undefined;
    for (const [organizationID, bytes] of heldByOrganization) {
      if (largest === undefined || bytes > heldBy(largest)) {
        largest = organizationID;
      }
    }
    return largest;
  };

  const admitLive = (organizationID: string, key: string, bytes: number) => {
    while (heldBy(organizationID) + bytes > part) {
      if (!evictOldest(organizationID)) {
        return false;
      }
    }
    while (heldInAll + bytes > share) {
      const largest = largestHolder();
      if (largest === undefined || !evictOldest(largest)) {
        return false;
      }
    }
    add(key, { organizationID, bytes, live: true });
    return true;
  };

  const keepResult = (key: string, bytes: number) => {
    const charge = remove(key);
    if (charge) {
      add(key, { organizationID: charge.organizationID, bytes, live: false });
    }
  };

  const release = (key: string) => {
    remove(key);
  };

  return { admitLive, keepResult, release };
}
