export interface Point {
  x: number;
  y: number;
}

export interface Line {
  slope: number;
  intercept: number;
}

export interface Capacity {
  machineGigabytes: number;
  shareBytes: number;
  partBytes: number;
  perService: number;
  perOrganization: number;
}

export interface StartRate {
  burst: number;
  perSecond: number;
}

export interface ServiceLimits {
  startRates: { endUser: StartRate; organization: StartRate; provider: StartRate };
  maxOpenResponses: number;
  maxSmallPendingUploads: number;
  smallUploadBytes: number;
  ledgerPoolSize: number;
  catchUpInFlight: number;
}

export interface LimitRow {
  name: string;
  value: string;
  dictations: number | undefined;
  note: string;
}

const gibibyte = 2 ** 30;

export function leastSquares(points: Point[]): Line {
  const count = points.length;
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / count;
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / count;
  const spread = points.reduce((sum, point) => sum + (point.x - meanX) ** 2, 0);
  if (count < 2 || spread === 0) {
    throw new Error("A slope needs at least two distinct ramps");
  }
  const slope = points.reduce((sum, point) => sum + (point.x - meanX) * (point.y - meanY), 0) / spread;
  return { slope, intercept: meanY - slope * meanX };
}

export function capacityOf(machineGigabytes: number, chargedBytes: number): Capacity {
  const shareBytes = Math.floor((machineGigabytes * gibibyte) / 4);
  const partBytes = Math.floor((machineGigabytes * gibibyte) / 32);
  return { machineGigabytes, shareBytes, partBytes, perService: Math.floor(shareBytes / chargedBytes), perOrganization: Math.floor(partBytes / chargedBytes) };
}

export function organizationsFor(units: number, startsPerUnit: number, organizationBurst: number): number {
  const unitsPerOrganization = Math.floor(organizationBurst / startsPerUnit);
  if (unitsPerOrganization < 1) {
    throw new Error("One Organization's start burst cannot hold one unit");
  }
  return Math.ceil(units / unitsPerOrganization);
}

export async function pool(count: number, limit: number, work: (index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const index = next;
      next += 1;
      await work(index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, count) }, worker));
}

export function ledgerPoolSizeOf(source: string): number {
  const found = /const ledgerPoolSize = (\d+);/.exec(source);
  if (!found?.[1]) {
    throw new Error("The ledger pool size was not found in service.ts");
  }
  return Number(found[1]);
}

/*
 * The limits other than memory that a number of live dictations meets: one
 * open response per event stream, catchUpInFlight chunk requests and as many
 * small bodies read at once during a catch-up, one ledger write a second on
 * the ledger pool, and the start buckets.
 */
export function otherLimits(limits: ServiceLimits): LimitRow[] {
  const { startRates, catchUpInFlight } = limits;
  const rate = (each: StartRate) => `burst ${each.burst}, ${each.perSecond}/s`;
  return [
    { name: "MAX_OPEN_RESPONSES, steady", value: String(limits.maxOpenResponses), dictations: limits.maxOpenResponses, note: "each live dictation keeps its event stream open, one open response" },
    {
      name: "MAX_OPEN_RESPONSES, all in catch-up",
      value: String(limits.maxOpenResponses),
      dictations: Math.floor(limits.maxOpenResponses / (1 + catchUpInFlight)),
      note: `event stream plus ${catchUpInFlight} chunk requests in flight; past it the tunnel answers busy`,
    },
    {
      name: "MAX_SMALL_PENDING_UPLOADS, all in catch-up",
      value: `${limits.maxSmallPendingUploads} bodies of at most ${limits.smallUploadBytes} bytes`,
      dictations: Math.floor(limits.maxSmallPendingUploads / catchUpInFlight),
      note: `${catchUpInFlight} chunk bodies read at once per dictation in catch-up; a chunk frame over ${limits.smallUploadBytes} bytes would queue with the 64 large uploads instead`,
    },
    { name: "ledger pool", value: `${limits.ledgerPoolSize} connections`, dictations: undefined, note: `one ledger write a second per live dictation: at most ${limits.ledgerPoolSize} x 1000 / (write ms) dictations` },
    { name: "starts per End User", value: rate(startRates.endUser), dictations: undefined, note: "one live dictation per End User in any case" },
    { name: "starts per Organization", value: rate(startRates.organization), dictations: startRates.organization.burst, note: "starts past the burst come at the sustained rate" },
    { name: "starts per service (provider)", value: rate(startRates.provider), dictations: startRates.provider.burst, note: "starts past the burst come at the sustained rate" },
  ];
}

/*
 * Partial text deltas that keep a dictation's text just under its text cap
 * (room minus margin, in UTF-8 bytes) and make V8 hold it as a two-byte
 * string: each delta starts with one Cyrillic letter, so every UTF-16 code
 * unit costs 2 bytes while most cost 1 byte of the cap.
 */
export function textDeltas(roomBytes: number, marginBytes: number): string[] {
  const delta = `ж${" word".repeat(12)}abc`;
  const deltaBytes = new TextEncoder().encode(delta).byteLength;
  return Array.from({ length: Math.floor((roomBytes - marginBytes - 1) / deltaBytes) }, () => delta);
}
