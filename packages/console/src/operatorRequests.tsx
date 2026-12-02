import { useState } from "react";
import type { FormEvent } from "react";
import { CopyID } from "./copyID.js";
import { Field } from "./formField.js";
import { formatDateTime } from "./formatting.js";
import type { Outcome } from "./managementAPI.js";
import type { OperatorAPI, OperatorOrganization } from "./operatorAPI.js";
import { operatorRefusal, tokenLimitError } from "./operatorMessages.js";

const settledRefusals = new Set([404, 409]);

interface RequestProps {
  api: OperatorAPI;
  organization: OperatorOrganization;
  onChanged: (message: string) => void;
}

function OrganizationRequestCard({
  api,
  organization,
  onChanged,
}: RequestProps) {
  const [limit, setLimit] = useState("");
  const [limitError, setLimitError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { name, organizationID } = organization;

  function settle(outcome: Outcome<unknown>, done: string, uncertain: string) {
    if (outcome.kind === "ok") {
      onChanged(done);
      return;
    }
    if (outcome.kind === "unknown") {
      onChanged(uncertain);
      return;
    }
    if (outcome.kind === "invalid") {
      setFailure(outcome.issues.map((issue) => issue.message).join(" "));
      return;
    }
    if (settledRefusals.has(outcome.status)) {
      onChanged(`${name}: ${operatorRefusal(outcome)} The list was reloaded.`);
      return;
    }
    setFailure(operatorRefusal(outcome));
  }

  async function approve(event: FormEvent): Promise<void> {
    event.preventDefault();
    const found = tokenLimitError(limit);
    setLimitError(found);
    if (found || busy) {
      return;
    }
    setFailure(undefined);
    setBusy(true);
    const outcome = await api.approveOrganization(
      organizationID,
      Number(limit),
    );
    setBusy(false);
    settle(
      outcome,
      `Approved ${name}. Its first API key works now.`,
      `We could not confirm whether ${name} was approved. The list was reloaded: check it.`,
    );
  }

  async function reject(): Promise<void> {
    setFailure(undefined);
    setBusy(true);
    const outcome = await api.rejectOrganization(organizationID);
    setBusy(false);
    setConfirming(false);
    settle(
      outcome,
      `Rejected ${name}.`,
      `We could not confirm whether ${name} was rejected. The list was reloaded: check it.`,
    );
  }

  let actions = (
    <button
      className="quiet"
      type="button"
      disabled={busy}
      onClick={() => setConfirming(true)}
    >
      Reject
    </button>
  );
  if (confirming) {
    actions = (
      <span className="actions">
        <span>Reject {name}? This deletes the request and its key.</span>
        <button
          className="danger-solid"
          type="button"
          disabled={busy}
          onClick={() => void reject()}
        >
          Confirm reject
        </button>
        <button
          className="secondary-button"
          type="button"
          disabled={busy}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </span>
    );
  }
  return (
    <li className="operator-request" aria-label={name}>
      <h3>{name}</h3>
      <dl>
        <dt>Organization ID</dt>
        <dd>
          <CopyID value={organizationID} />
        </dd>
        <dt>Clerk Organization</dt>
        <dd className="clerk-id">
          {organization.clerkOrganizationID ?? "Not linked"}
        </dd>
        <dt>Requested</dt>
        <dd>{formatDateTime(organization.createdAt)}</dd>
      </dl>
      <div className="fingerprint">
        <span>Enrollment key fingerprint</span>
        <code>{organization.enrollmentFingerprint ?? "None"}</code>
        <p className="helper-text">
          Before you approve, compare this fingerprint with the customer over a
          channel you already trust. Approve only when every group matches.
        </p>
      </div>
      <form
        aria-label={`Approve ${name}`}
        onSubmit={(event) => void approve(event)}
      >
        <Field label="Monthly token limit" error={limitError}>
          <input
            inputMode="numeric"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
          />
        </Field>
        <button className="cta-button" type="submit" disabled={busy}>
          Approve
        </button>
        {actions}
      </form>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
    </li>
  );
}

export interface OperatorRequestsProps {
  api: OperatorAPI;
  requests: OperatorOrganization[];
  onChanged: (message: string) => void;
}

export function OperatorRequests({
  api,
  requests,
  onChanged,
}: OperatorRequestsProps) {
  return (
    <section className="operator-requests" aria-label="Requests">
      <h2>Requests</h2>
      <p className="helper-text">
        Organizations that a customer's <code>init</code> asked for. Their first
        API key works once you approve them.
      </p>
      {requests.length === 0 && (
        <p className="table-empty">No request waits for approval.</p>
      )}
      <ul>
        {requests.map((organization) => (
          <OrganizationRequestCard
            key={organization.organizationID}
            api={api}
            organization={organization}
            onChanged={onChanged}
          />
        ))}
      </ul>
    </section>
  );
}
