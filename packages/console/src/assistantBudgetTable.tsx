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

export function AssistantBudgetTable({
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
    <section className="usage-assistants">
      <h3>Assistant caps</h3>
      <p className="helper-text">
        What each capped Assistant used, for all its End Users together, this
        UTC day and month. Held tokens are reserved by the Turns that run now.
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
    </section>
  );
}
