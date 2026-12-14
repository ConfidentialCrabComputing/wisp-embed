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
 * holds the most among those that keep a text. Nothing goes when even all
 * kept texts would not make room. onEvict drops a kept text the moment its
 * charge goes.
 */
export function createRealtimeMemory(totalBytes: number, onEvict: (key: string) => void): RealtimeMemory {
  const share = Math.floor(totalBytes * shareOfMemory);
  const part = Math.floor(share * partOfShare);
  const charges = new Map<string, Charge>();
  const heldByOrganization = new Map<string, number>();
  const keptByOrganization = new Map<string, Set<string>>();
  let heldInAll = 0;

  const heldBy = (organizationID: string) => heldByOrganization.get(organizationID) ?? 0;

  const add = (key: string, charge: Charge) => {
    charges.set(key, charge);
    heldByOrganization.set(charge.organizationID, heldBy(charge.organizationID) + charge.bytes);
    heldInAll += charge.bytes;
    if (!charge.live) {
      const kept = keptByOrganization.get(charge.organizationID) ?? new Set<string>();
      kept.add(key);
      keptByOrganization.set(charge.organizationID, kept);
    }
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
    const kept = keptByOrganization.get(charge.organizationID);
    kept?.delete(key);
    if (kept?.size === 0) {
      keptByOrganization.delete(charge.organizationID);
    }
    return charge;
  };

  const evictOldest = (organizationID: string) => {
    const [oldest] = keptByOrganization.get(organizationID) ?? [];
    if (oldest === undefined) {
      return false;
    }
    remove(oldest);
    onEvict(oldest);
    return true;
  };

  const largestKeeper = () => {
    let largest: string | undefined;
    for (const organizationID of keptByOrganization.keys()) {
      if (largest === undefined || heldBy(organizationID) > heldBy(largest)) {
        largest = organizationID;
      }
    }
    return largest;
  };

  const keptBytesOf = (organizationIDs: Iterable<string>) => {
    let bytes = 0;
    for (const organizationID of organizationIDs) {
      for (const key of keptByOrganization.get(organizationID) ?? []) {
        bytes += charges.get(key)?.bytes ?? 0;
      }
    }
    return bytes;
  };

  const admitLive = (organizationID: string, key: string, bytes: number) => {
    const liveOfOrganization = heldBy(organizationID) - keptBytesOf([organizationID]);
    const liveInAll = heldInAll - keptBytesOf(keptByOrganization.keys());
    if (liveOfOrganization + bytes > part || liveInAll + bytes > share) {
      return false;
    }
    while (heldBy(organizationID) + bytes > part) {
      if (!evictOldest(organizationID)) {
        return false;
      }
    }
    while (heldInAll + bytes > share) {
      const largest = largestKeeper();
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
