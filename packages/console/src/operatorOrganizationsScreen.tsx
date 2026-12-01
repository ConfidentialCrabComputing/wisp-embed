import { Fragment, useEffect, useRef, useState } from "react";
import { formatCount, formatDateTime } from "./formatting.js";
import { OperatorCreateForm } from "./operatorCreateForm.js";
import type {
  CreatedOrganization,
  OperatorAPI,
  OperatorOrganization,
} from "./operatorAPI.js";
import { operatorRefusal } from "./operatorMessages.js";
import { OperatorOrganizationEditor } from "./operatorOrganizationEditor.js";

function CopyID({ value }: { value: string }) {
  const [label, setLabel] = useState("Copy");
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setLabel("Copied");
    } catch {
      setLabel("Select and copy");
    }
  }
  return (
    <span className="copy-id">
      <code>{value}</code>
      <button
        className="quiet"
        aria-label={`Copy ${value}`}
        onClick={() => void copy()}
      >
        {label}
      </button>
    </span>
  );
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

  let table = <p className="helper-text">Loading Organizations…</p>;
  if (organizations) {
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
            {organizations.length === 0 && (
              <tr>
                <td colSpan={6} className="empty-cell">
                  No Organization yet.
                </td>
              </tr>
            )}
            {organizations.map((organization) => (
              <Fragment key={organization.organizationID}>
                <tr>
                  <td>{organization.name}</td>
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
        Every customer Organization of the Embed service. Create one from the
        public key its backend sends you, then give it the Organization ID.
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
      {table}
      <OperatorCreateForm
        api={api}
        onCreated={onCreated}
        onUncertain={read}
      />
    </section>
  );
}
