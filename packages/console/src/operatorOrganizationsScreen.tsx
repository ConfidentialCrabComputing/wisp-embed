import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CopyID } from "./copyID.js";
import { formatCount, formatDateTime } from "./formatting.js";
import { OperatorCreateForm } from "./operatorCreateForm.js";
import type {
  CreatedOrganization,
  OperatorAPI,
  OperatorOrganization,
} from "./operatorAPI.js";
import { operatorRefusal } from "./operatorMessages.js";
import { OperatorOrganizationEditor } from "./operatorOrganizationEditor.js";
import { OperatorRequests } from "./operatorRequests.js";

function StartedAlone({ organization }: { organization: OperatorOrganization }) {
  if (organization.limitRequestedAt) {
    return (
      <span className="state-pill" data-state="pending">
        Asks for a higher limit
      </span>
    );
  }
  if (organization.selfService) {
    return <span className="state-pill">Started alone</span>;
  }
  return null;
}

export function OperatorOrganizationsScreen({ api }: { api: OperatorAPI }) {
  const [organizations, setOrganizations] = useState<OperatorOrganization[]>();
  const [listFailure, setListFailure] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [created, setCreated] = useState<CreatedOrganization>();
  const [editing, setEditing] = useState<string>();
  const [saving, setSaving] = useState(false);
  const reads = useRef(0);

  async function read(): Promise<boolean> {
    reads.current += 1;
    const request = reads.current;
    const outcome = await api.listOrganizations();
    if (reads.current !== request) {
      return false;
    }
    if (outcome.kind === "ok") {
      setOrganizations(outcome.value);
      setListFailure(undefined);
      return true;
    }
    if (outcome.kind === "refused") {
      setListFailure(operatorRefusal(outcome));
      return false;
    }
    setListFailure("The Organizations could not be loaded.");
    return false;
  }

  useEffect(() => {
    void read();
    return () => {
      reads.current += 1;
    };
  }, [api]);

  function onCreated(organization: CreatedOrganization): void {
    setMessage(undefined);
    setCreated(organization);
    void read();
  }

  function onChanged(text: string): void {
    setMessage(text);
    void read();
  }

  let table = <p className="helper-text loading">Loading Organizations…</p>;
  let requests: ReactNode = null;
  if (organizations) {
    const approved = organizations.filter(
      (organization) => organization.approved,
    );
    requests = (
      <OperatorRequests
        api={api}
        requests={organizations.filter(
          (organization) => !organization.approved,
        )}
        onChanged={onChanged}
      />
    );
    table = (
      <div className="table-wrap operator-table">
        <table aria-label="Organizations">
          <thead>
            <tr>
              <th>Name</th>
              <th>Organization ID</th>
              <th className="number">Monthly limit</th>
              <th>Clerk Organization</th>
              <th>Created</th>
              <th>
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {approved.length === 0 && (
              <tr>
                <td colSpan={6} className="empty-cell">
                  No Organization yet.
                </td>
              </tr>
            )}
            {approved.map((organization) => (
              <Fragment key={organization.organizationID}>
                <tr>
                  <td>
                    {organization.name}
                    <StartedAlone organization={organization} />
                  </td>
                  <td>
                    <CopyID value={organization.organizationID} />
                  </td>
                  <td className="number">
                    {formatCount(organization.monthlyTokenLimit)}
                  </td>
                  <td className="clerk-id">
                    {organization.clerkOrganizationID ?? "Not linked"}
                  </td>
                  <td>{formatDateTime(organization.createdAt)}</td>
                  <td>
                    <button
                      className="quiet"
                      aria-label={`Edit ${organization.name}`}
                      disabled={saving}
                      onClick={() => setEditing(organization.organizationID)}
                    >
                      Edit
                    </button>
                  </td>
                </tr>
                {editing === organization.organizationID && (
                  <tr>
                    <td colSpan={6}>
                      <OperatorOrganizationEditor
                        api={api}
                        organization={organization}
                        onChanged={onChanged}
                        onSaving={setSaving}
                        onClose={() => setEditing(undefined)}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <section className="single-screen" aria-label="Organizations">
      <div className="screen-heading">
        <h1>Organizations</h1>
        <button className="quiet" onClick={() => void read()}>
          Reload list
        </button>
      </div>
      <p className="helper-text">
        Every customer Organization of the Embed service. Approve the requests
        that a customer's init sends, or create an Organization from the public
        key its backend sends you.
      </p>
      {created && (
        <div className="message operator-created" role="status">
          <p>
            Created {created.name}. Send this Organization ID to its backend,
            which then enrolls to get its first API key:
          </p>
          <CopyID value={created.organizationID} />
        </div>
      )}
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      {listFailure && (
        <p className="error" role="alert">
          {listFailure}
        </p>
      )}
      {requests}
      {table}
      <OperatorCreateForm api={api} onCreated={onCreated} onUncertain={read} />
    </section>
  );
}
