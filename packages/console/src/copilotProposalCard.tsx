import { useRef } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import type { Route } from "./consoleRoutes.js";
import { applyProposal, visibleText } from "./copilotProposals.js";
import type { Decision, FieldChange, Proposal } from "./copilotProposals.js";
import type { ManagementAPI } from "./managementAPI.js";
import { useRefresh } from "./refresh.js";
import { useHasUnsavedEdits } from "./unsavedEdits.js";

export interface ProposalDecisions {
  api: () => ManagementAPI;
  navigate: (route: Route) => void;
  update: (proposal: Proposal) => void;
  remember: (assistantID: string, updatedAt: string) => void;
}

export type Decide = (proposal: Proposal, accepted: boolean) => void;

export function decisionUpdate(
  proposal: Proposal,
  assistantID: string | undefined,
): string {
  const result = `Proposal ${proposal.proposalID} result: ${proposal.state}.`;
  if (proposal.state === "applied") {
    return `${result} The Member accepted it. The Assistant with assistantID ${assistantID} is saved.`;
  }
  if (proposal.state === "refused") {
    return `${result} The Member refused it. Nothing changed.`;
  }
  if (proposal.state === "stale") {
    return `${result} The Assistant changed after the proposal. Nothing changed. Read the Assistant again before a new proposal.`;
  }
  if (proposal.state === "uncertain") {
    return `${result} The Member accepted it, but the service did not confirm the save. Do not propose it again before the Member checks the Assistant.`;
  }
  return `${result} Nothing changed: ${proposal.problem ?? "the service refused it"}`;
}

const stateLabels: Record<Proposal["state"], string> = {
  waiting: "",
  applying: "Saving…",
  applied: "Saved.",
  refused: "Refused. Nothing changed.",
  stale:
    "Not saved: the Assistant changed after this proposal. Nothing changed.",
  uncertain:
    "The service did not confirm the save. Check the Assistant before you ask again.",
  failed: "Not saved.",
};

const reloadAfter: Proposal["state"][] = ["applied", "stale", "uncertain"];

const unsavedEditsProblem =
  "Nothing saved: the editor has unsaved changes. Save or discard them, then select Accept again.";

/*
 * Applies or refuses a proposal once, on the Member's click only, then tells
 * the Copilot the result with a Contextual Update. A second click on the
 * same proposal does nothing, even before the card renders again.
 */
export function useProposalDecision({
  api,
  navigate,
  update,
  remember,
}: ProposalDecisions): Decide {
  const { sendContextualUpdate } = useConversation();
  const refresh = useRefresh();
  const hasUnsavedEdits = useHasUnsavedEdits();
  const decided = useRef(new Set<string>());

  async function decide(proposal: Proposal, accepted: boolean): Promise<void> {
    let result: Proposal = {
      ...proposal,
      state: "refused",
      problem: undefined,
    };
    let assistantID = proposal.assistantID;
    if (accepted) {
      update({ ...proposal, state: "applying", problem: undefined });
      const decision: Decision = await Promise.resolve()
        .then(() => applyProposal(api(), proposal))
        .catch(() => ({
          state: "failed",
          problem: "The Console could not reach the service.",
        }));
      if (decision.assistantID && decision.updatedAt) {
        remember(decision.assistantID, decision.updatedAt);
      }
      result = {
        ...proposal,
        state: decision.state,
        problem: decision.problem,
      };
      assistantID = decision.assistantID ?? assistantID;
    }
    update(result);
    if (reloadAfter.includes(result.state)) {
      refresh();
    }
    if (result.state === "applied" && assistantID) {
      navigate({ view: "knowledgeBase", assistantID });
    }
    await sendContextualUpdate(decisionUpdate(result, assistantID)).catch(() =>
      update({ ...result, copilotNotTold: true }),
    );
  }

  return (proposal, accepted) => {
    if (decided.current.has(proposal.proposalID)) {
      return;
    }
    if (accepted && hasUnsavedEdits()) {
      update({ ...proposal, problem: unsavedEditsProblem });
      return;
    }
    decided.current.add(proposal.proposalID);
    void decide(proposal, accepted);
  };
}

function title(proposal: Proposal): string {
  if (proposal.assistantID === undefined) {
    return `Create the Assistant "${visibleText(proposal.after.name)}"?`;
  }
  return `Change the Assistant "${visibleText(proposal.before?.name ?? proposal.after.name)}"?`;
}

function summary(proposal: Proposal): string | undefined {
  if (proposal.before === undefined) {
    return undefined;
  }
  const labels = proposal.changes.map((change) => change.label);
  let noun = "changes";
  if (labels.length === 1) {
    noun = "change";
  }
  return `${labels.length} ${noun}: ${labels.join(", ")}.`;
}

function ChangeRow({ change }: { change: FieldChange }) {
  return (
    <div className="copilot-change">
      <dt>{change.label}</dt>
      <dd>
        {change.before !== undefined && (
          <del>
            <span className="visually-hidden">Before: </span>
            {change.before}
          </del>
        )}
        <ins>
          <span className="visually-hidden">After: </span>
          {change.after}
        </ins>
      </dd>
    </div>
  );
}

export function ProposalCard({
  proposal,
  decide,
}: {
  proposal: Proposal;
  decide: Decide;
}) {
  const headingID = `proposal-${proposal.proposalID}`;
  const toolsChanged = proposal.changes.some((change) =>
    change.label.startsWith("Client Tool"),
  );
  const changeList = summary(proposal);
  return (
    <section className="copilot-proposal" aria-labelledby={headingID}>
      <h3 id={headingID}>{title(proposal)}</h3>
      {changeList && <p className="copilot-proposal-summary">{changeList}</p>}
      <dl>
        {proposal.changes.map((change) => (
          <ChangeRow key={change.label} change={change} />
        ))}
      </dl>
      {toolsChanged &&
        proposal.before &&
        proposal.before.clientTools.length > 0 && (
          <details>
            <summary>Client Tools before the change</summary>
            <pre>{JSON.stringify(proposal.before.clientTools, null, 2)}</pre>
          </details>
        )}
      {toolsChanged && proposal.after.clientTools.length > 0 && (
        <details>
          <summary>Client Tools after the change</summary>
          <pre>{JSON.stringify(proposal.after.clientTools, null, 2)}</pre>
        </details>
      )}
      {proposal.state === "waiting" && proposal.problem && (
        <p className="copilot-proposal-state" role="status">
          {proposal.problem}
        </p>
      )}
      {proposal.state === "waiting" && (
        <div className="copilot-proposal-actions">
          <button
            type="button"
            className="cta-button"
            onClick={() => decide(proposal, true)}
          >
            Accept
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => decide(proposal, false)}
          >
            Refuse
          </button>
        </div>
      )}
      {proposal.state !== "waiting" && (
        <p className="copilot-proposal-state" role="status">
          {stateLabels[proposal.state]} {proposal.problem}
          {proposal.copilotNotTold &&
            " The Copilot was not told: tell it in the chat."}
        </p>
      )}
    </section>
  );
}
