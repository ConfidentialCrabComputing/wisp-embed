interface SSEEvent {
  event: string;
  data: string;
}

function parseEvent(raw: string): SSEEvent | undefined {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.startsWith(":")) {
      continue;
    }
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) {
    return undefined;
  }
  return { event, data: dataLines.join("\n") };
}

function normalizeLineEndings(text: string, final: boolean): string {
  const withoutCrLf = text.replace(/\r\n/g, "\n");
  if (final) {
    return withoutCrLf.replace(/\r/g, "\n");
  }
  return withoutCrLf.replace(/\r(?=[\s\S])/g, "\n");
}

export async function* readSSE(body: AsyncIterable<Uint8Array>): AsyncGenerator<SSEEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer = normalizeLineEndings(buffer + decoder.decode(chunk, { stream: true }), false);
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const parsed = parseEvent(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      if (parsed) {
        yield parsed;
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
  const rest = parseEvent(normalizeLineEndings(buffer + decoder.decode(), true).trim());
  if (rest) {
    yield rest;
  }
}
