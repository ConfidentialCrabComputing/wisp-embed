import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import type { AssistantClient } from "@usewisp/embed-sdk/client";

export interface CapabilityReader {
  want: () => void;
  read: () => void;
  forget: () => void;
}

/*
 * Reads the Assistant's capabilities once per client while a component wants
 * them, showing only the current client's answer; a failed read is tried
 * again when asked next.
 */
export function createCapabilityReader(host: { client: () => AssistantClient | undefined; read: (on: AssistantClient) => Promise<Capabilities>; show: (capabilities: Capabilities) => void }): CapabilityReader {
  let wanted = false;
  let readFrom: AssistantClient | undefined;
  const read = () => {
    const on = host.client();
    if (!on || !wanted || readFrom === on) {
      return;
    }
    readFrom = on;
    void host.read(on).then(
      (capabilities) => {
        if (on === host.client()) {
          host.show(capabilities);
        }
      },
      () => {
        if (readFrom === on) {
          readFrom = undefined;
        }
      },
    );
  };
  return {
    want: () => {
      wanted = true;
      read();
    },
    read,
    forget: () => {
      readFrom = undefined;
    },
  };
}
