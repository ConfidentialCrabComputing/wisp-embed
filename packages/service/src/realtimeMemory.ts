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

  const held = (organizationID?: string) => {
    let bytes = 0;
    for (const charge of charges.values()) {
      if (organizationID === undefined || charge.organizationID === organizationID) {
        bytes += charge.bytes;
      }
    }
    return bytes;
  };

  const evictOldest = (organizationID: string) => {
    for (const [key, charge] of charges) {
      if (charge.organizationID === organizationID && !charge.live) {
        charges.delete(key);
        onEvict(key);
        return true;
      }
    }
    return false;
  };

  const largestHolder = () => {
    const totals = new Map<string, number>();
    for (const charge of charges.values()) {
      totals.set(charge.organizationID, (totals.get(charge.organizationID) ?? 0) + charge.bytes);
    }
    let largest: string | undefined;
    for (const [organizationID, bytes] of totals) {
      if (largest === undefined || bytes > (totals.get(largest) ?? 0)) {
        largest = organizationID;
      }
    }
    return largest;
  };

  const admitLive = (organizationID: string, key: string, bytes: number) => {
    while (held(organizationID) + bytes > part) {
      if (!evictOldest(organizationID)) {
        return false;
      }
    }
    while (held() + bytes > share) {
      const largest = largestHolder();
      if (largest === undefined || !evictOldest(largest)) {
        return false;
      }
    }
    charges.set(key, { organizationID, bytes, live: true });
    return true;
  };

  const keepResult = (key: string, bytes: number) => {
    const charge = charges.get(key);
    if (!charge) {
      return;
    }
    charges.delete(key);
    charges.set(key, { organizationID: charge.organizationID, bytes, live: false });
  };

  return { admitLive, keepResult, release: (key) => charges.delete(key) };
}
