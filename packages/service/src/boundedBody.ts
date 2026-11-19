import { concatBytes } from "@wisp-embed/protocol/channelBytes";
import type { Bytes } from "@wisp-embed/protocol/channelBytes";

export type BoundedBody = Bytes | "tooLarge" | "unreadable";

export function declaredTooLarge(contentLength: string | undefined, limit: number): boolean {
  return contentLength !== undefined && /^[0-9]+$/.test(contentLength) && Number(contentLength) > limit;
}

export async function readBounded(body: ReadableStream<Uint8Array> | null, limit: number): Promise<BoundedBody> {
  if (!body) {
    return new Uint8Array(0);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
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
