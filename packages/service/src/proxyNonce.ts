import { randomBytes } from "node:crypto";

export function proxyNonce(): string {
  return randomBytes(32).toString("hex");
}
