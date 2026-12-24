import { backOfficeSessionTokenPath } from "@usewisp/embed-protocol/backOfficeKey";
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createChannel } from "@usewisp/embed-sdk/channel";

export interface StaffService {
  serviceURL: string;
  assistantID: string;
  verification?: "off";
}

/** Trades the pass that the back office signed for a Session Token, on a channel to a verified service. */
export async function tradeStaffPass(service: StaffService, pass: string): Promise<SessionToken> {
  const channel = createChannel({ serviceURL: service.serviceURL, verification: service.verification });
  try {
    const answer = await channel.request({ method: "POST", path: backOfficeSessionTokenPath(service.assistantID), headers: { "content-type": "application/json" }, body: JSON.stringify({ pass }) });
    if (!(answer instanceof Response)) {
      throw new Error(answer.failure);
    }
    const body: unknown = await answer.json();
    if (!answer.ok) {
      throw new Error(`The service refused the Staff Pass (${answer.status})`);
    }
    return sessionTokenSchema.parse(body);
  } finally {
    channel.close();
  }
}
