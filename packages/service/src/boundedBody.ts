import { concatBytes } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";

export type BoundedBody = Bytes | "tooLarge" | "unreadable";

export function declaredTooLarge(contentLength: string | undefined, limit: number): boolean {
  return contentLength !== undefined && /^[0-9]+$/.test(contentLength) && Number(contentLength) > limit;
}

type ReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

function readWithin(reader: ReadableStreamDefaultReader<Uint8Array>, idleMs: number | undefined): Promise<ReadResult | "idle"> {
  if (idleMs === undefined) {
    return reader.read();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<"idle">((resolve) => {
    timer = setTimeout(() => resolve("idle"), idleMs);
  });
  return Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer));
}

export async function readBounded(body: ReadableStream<Uint8Array> | null, limit: number, idleMs?: number): Promise<BoundedBody> {
  if (!body) {
    return new Uint8Array(0);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const result = await readWithin(reader, idleMs);
      if (result === "idle") {
        void reader.cancel().catch(() => undefined);
        return "unreadable";
      }
      const { done, value } = result;
      if (done) {
        return concatBytes(...chunks);
      }
      length += value.length;
      if (length > limit) {
        void reader.cancel().catch(() => undefined);
        return "tooLarge";
      }
      chunks.push(value);
    }
  } catch {
    return "unreadable";
  }
}
