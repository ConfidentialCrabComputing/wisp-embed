const maxRefusalBytes = 64 * 1024;
const contextOverflowPatterns = [/maximum context length/i, /exceeds .{0,40}context length/i, /context length exceeded/i];

async function boundedText(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const read = async () => {
    try {
      return await reader.read();
    } catch {
      return undefined;
    }
  };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let next = await read();
  while (next && !next.done && size < maxRefusalBytes) {
    chunks.push(next.value);
    size += next.value.byteLength;
    next = await read();
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).subarray(0, maxRefusalBytes).toString("utf8");
}

/*
 * Whether a refused request is the provider's refusal for exceeding the
 * context window, recognized as wisp-proxy does (context-length-refusal.ts):
 * a 400 whose body, read up to 64 KB whatever its framing, holds one of three
 * narrow phrases. Any other refusal is not.
 */
export async function isContextOverflow(response: Response): Promise<boolean> {
  if (response.status !== 400 || !response.body) {
    return false;
  }
  const text = await boundedText(response.body);
  return contextOverflowPatterns.some((pattern) => pattern.test(text));
}
