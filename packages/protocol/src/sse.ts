export interface SSEEvent {
  event: string;
  data: string;
  eventID?: string;
}

function fieldValue(line: string, name: string): string | undefined {
  if (!line.startsWith(`${name}:`)) {
    return undefined;
  }
  return line.slice(name.length + 1).replace(/^ /, "");
}

function parseEvent(raw: string): SSEEvent | undefined {
  let event = "message";
  let eventID: string | undefined;
  const dataLines: string[] = [];
  for (const line of raw.split("\n")) {
    event = fieldValue(line, "event") ?? event;
    eventID = fieldValue(line, "id") ?? eventID;
    const data = fieldValue(line, "data");
    if (data !== undefined) {
      dataLines.push(data);
    }
  }
  if (dataLines.length === 0) {
    return undefined;
  }
  const parsed: SSEEvent = { event, data: dataLines.join("\n") };
  if (eventID !== undefined) {
    parsed.eventID = eventID;
  }
  return parsed;
}

function normalizeLineEndings(text: string, final: boolean): string {
  const withoutCrLf = text.replace(/\r\n/g, "\n");
  if (final) {
    return withoutCrLf.replace(/\r/g, "\n");
  }
  return withoutCrLf.replace(/\r(?=[\s\S])/g, "\n");
}

export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      buffer = normalizeLineEndings(buffer + decoder.decode(chunk.value, { stream: true }), false);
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
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function sseFrame(eventID: string, data: string): string {
  return `id: ${eventID}\ndata: ${data}\n\n`;
}
