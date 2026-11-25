import { randomUUID } from "node:crypto";

export function withMessageID(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && !("messageID" in parsed)) {
      return JSON.stringify({ messageID: randomUUID(), ...parsed });
    }
  } catch {
    return body;
  }
  return body;
}
