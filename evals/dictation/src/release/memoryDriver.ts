import { pathToFileURL } from "node:url";
import { chunkBytes, realtimeChunkPath } from "../../../../packages/protocol/src/realtimeDictation.js";
import { serviceFetch } from "../../../../packages/service/tests/helpers/sealed.js";

export interface ChunkTarget {
  serviceURL: string;
  assistantID: string;
  token: string;
  dictationID: string;
  acceptanceID: string;
}

export interface DriverOrder {
  targets: ChunkTarget[];
  from: number;
  count: number;
}

export interface DriverReport {
  sent: number;
  refused: number;
  statuses: Record<string, number>;
}

export async function sendChunk(target: ChunkTarget, index: number): Promise<number> {
  const answer = await serviceFetch(`${target.serviceURL}${realtimeChunkPath(target.assistantID, target.dictationID, target.acceptanceID, index)}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${target.token}`, "content-type": "application/octet-stream" },
    body: new Uint8Array(chunkBytes),
  });
  await answer.body?.cancel();
  return answer.status;
}

export async function sendInOrder(order: DriverOrder): Promise<DriverReport> {
  const report: DriverReport = { sent: 0, refused: 0, statuses: {} };
  await Promise.all(
    order.targets.map(async (target) => {
      for (let index = order.from; index < order.from + order.count; index += 1) {
        const status = await sendChunk(target, index).catch((error: unknown) => String(error));
        report.sent += 1;
        report.statuses[status] = (report.statuses[status] ?? 0) + 1;
        if (status !== 204) {
          report.refused += 1;
        }
      }
    }),
  );
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.on("message", (order: DriverOrder) => {
    void sendInOrder(order).then((report) => process.send?.(report));
  });
}
