import type { AssistantLookup } from "./assistantLookup.js";
import { assistantName } from "./assistantLookup.js";
import type { AssistantBudget, TokenBudget } from "./managementAPI.js";
import { count } from "./usageSums.js";

function TokenCell({
  label,
  budget,
}: {
  label: string;
  budget: TokenBudget | null;
}) {
  const shown = <span className="mobile-label">{label}: </span>;
  if (budget === null) {
    return (
      <td className="number">
        {shown}No cap
      </td>
    );
  }
  return (
    <td className="number">
      {shown}
      {count.format(budget.usedTokens)} of {count.format(budget.limit)}
      <small className="estimate-note">
        {count.format(budget.heldTokens)} held,{" "}
        {count.format(budget.remainingTokens)} left
      </small>
    </td>
  );
}

function TurnsCell({ turns }: { turns: AssistantBudget["concurrentTurns"] }) {
  const shown = <span className="mobile-label">Turns running: </span>;
  if (turns === null) {
    return (
      <td className="number">
        {shown}No cap
      </td>
    );
  }
  return (
    <td className="number">
      {shown}
      {count.format(turns.running)} of {count.format(turns.limit)}
    </td>
  );
}

function UnavailableCaps({
  assistantIDs,
  lookup,
}: {
  assistantIDs: string[];
  lookup: AssistantLookup;
}) {
  if (assistantIDs.length === 0) {
    return null;
  }
  const names = assistantIDs
    .map((assistantID) => assistantName(lookup, assistantID))
    .join(", ");
  return (
    <p className="notice" role="status">
      The caps of {names} could not be read. Their tokens still count in the
      totals above.
    </p>
  );
}

function BudgetRows({
  budgets,
  lookup,
}: {
  budgets: AssistantBudget[];
  lookup: AssistantLookup;
}) {
  if (budgets.length === 0) {
    return null;
  }
  return (
    <>
      <p className="helper-text">
        What each capped Assistant used, for all its End Users together, this
        UTC day and month. Held tokens are reserved by the Turns and titles in
        progress, and by Turns that a restart stopped, until their holds expire.
      </p>
      <table className="usage-table" aria-label="Assistant caps">
        <thead>
          <tr>
            <th>Assistant</th>
            <th className="number">Today</th>
            <th className="number">This month</th>
            <th className="number">Turns running</th>
          </tr>
        </thead>
        <tbody>
          {budgets.map((budget) => (
            <tr key={budget.assistantID}>
              <td>
                {assistantName(lookup, budget.assistantID)}
                {budget.organizationBindsFirst && (
                  <span className="binds-tag">
                    Organization limit binds first
                  </span>
                )}
              </td>
              <TokenCell label="Today" budget={budget.day} />
              <TokenCell label="This month" budget={budget.month} />
              <TurnsCell turns={budget.concurrentTurns} />
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function AssistantBudgetTable({
  budgets,
  unavailable,
  lookup,
}: {
  budgets: AssistantBudget[];
  unavailable: string[];
  lookup: AssistantLookup;
}) {
  if (budgets.length === 0 && unavailable.length === 0) {
    return null;
  }
  return (
    <section className="usage-assistants">
      <h3>Assistant caps</h3>
      <UnavailableCaps assistantIDs={unavailable} lookup={lookup} />
      <BudgetRows budgets={budgets} lookup={lookup} />
    </section>
  );
}
