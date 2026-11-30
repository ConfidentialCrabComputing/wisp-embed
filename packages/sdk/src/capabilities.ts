import { capabilitiesPath, capabilitiesSchema } from "@usewisp/embed-protocol/capabilities";
import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { expectOK, parsed } from "./transport.js";
import type { Transport } from "./transport.js";

export async function readCapabilities(transport: Transport, assistantID: string, signal?: AbortSignal): Promise<Capabilities> {
  const response = await expectOK(await transport.send(capabilitiesPath(assistantID), { method: "GET", signal }), 200);
  return parsed(response, capabilitiesSchema);
}
