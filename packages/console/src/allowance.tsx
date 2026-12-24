import { useState } from "react";
import { formatCount, formatDay } from "./formatting.js";
import type { ManagementAPI, Usage, WispOrganization } from "./managementAPI.js";
import { outcomeText } from "./outcomeText.js";
import { conversationsUsed } from "./sitesOverview.js";

/** What the whole Organization used this month in conversations, and the way to ask for more while Wisp has not raised its first limit. */
export function Allowance({ api, usage, organization, onAsked }: { api: Pick<ManagementAPI, "requestHigherLimit">; usage: Usage; organization: WispOrganization | undefined; onAsked: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { usedTokens, monthlyTokenLimit } = usage.organization;

  async function ask(): Promise<void> {
    setBusy(true);
    setProblem(undefined);
    const outcome = await api.requestHigherLimit();
    setBusy(false);
    if (outcome.kind !== "ok") {
      setProblem(outcomeText(outcome));
      return;
    }
    onAsked();
  }

  return (
    <div className="allowance">
      <p>
        <strong>
          About {formatCount(conversationsUsed(usedTokens))} of {formatCount(conversationsUsed(monthlyTokenLimit))} conversations used this month
        </strong>
        , by your visitors and your team, on all your sites.
      </p>
      {organization?.selfService && !organization.limitRequestedAt && (
        <button type="button" className="outline-button" disabled={busy} onClick={() => void ask()}>
          Ask for more
        </button>
      )}
      {organization?.limitRequestedAt && <p>You asked for more on {formatDay(organization.limitRequestedAt)}. Wisp writes to you.</p>}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
