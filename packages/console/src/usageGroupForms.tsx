import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Field } from "./formField.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { tokenLimitError } from "./operatorMessages.js";
import { useRefreshEpoch } from "./refresh.js";
import type {
  UsageGroup,
  UsageGroupMonth,
  UsageGroupPolicy,
} from "./usageGroupsAPI.js";
import { loaded } from "./usageReportPanel.js";
import { refusalMessage } from "./workspaceMessages.js";

type LimitInput = { limit: number | null } | { error: string };

function failureOf<T>(outcome: Outcome<T>): string {
  if (outcome.kind === "invalid") {
    return outcome.issues.map((issue) => issue.message).join(" ");
  }
  if (outcome.kind === "refused") {
    return refusalMessage(outcome);
  }
  return "The service did not confirm the change. Refresh to check it.";
}

function limitInput(text: string): LimitInput {
  if (text.trim() === "") {
    return { limit: null };
  }
  const error = tokenLimitError(text);
  if (error !== undefined) {
    return { error };
  }
  return { limit: Number(text) };
}

function limitText(limit: number | null): string {
  if (limit === null) {
    return "";
  }
  return String(limit);
}

function PolicyForm({
  api,
  policy,
  onSaving,
  onSaved,
}: {
  api: ManagementAPI;
  policy: UsageGroupPolicy;
  onSaving: () => void;
  onSaved: (policy: UsageGroupPolicy) => void;
}) {
  const [limit, setLimit] = useState(
    limitText(policy.defaultMonthlyTokenLimit),
  );
  const [required, setRequired] = useState(policy.required);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    onSaving();
    const parsed = limitInput(limit);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setError(undefined);
    setSaving(true);
    const outcome = await api.writeUsageGroupPolicy({
      defaultMonthlyTokenLimit: parsed.limit,
      required,
    });
    setSaving(false);
    if (outcome.kind === "ok") {
      onSaved(outcome.value);
      return;
    }
    setError(failureOf(outcome));
  }

  return (
    <form
      className="usage-group-form"
      aria-label="Rules for every usage group"
      onSubmit={(event) => void save(event)}
    >
      <Field label="Default monthly limit per group (tokens)" error={error}>
        <input
          inputMode="numeric"
          placeholder="No limit"
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
        />
      </Field>
      <Field
        label="Require a usage group on each Session Token"
        error={undefined}
      >
        <input
          type="checkbox"
          checked={required}
          onChange={(event) => setRequired(event.target.checked)}
        />
      </Field>
      <div className="actions">
        <button className="secondary-button" type="submit" disabled={saving}>
          Save rules
        </button>
      </div>
    </form>
  );
}

export function PolicySection({
  api,
  onSaved,
}: {
  api: ManagementAPI;
  onSaved: () => void;
}) {
  const [policy, setPolicy] = useState<Outcome<UsageGroupPolicy>>();
  const [saved, setSaved] = useState(false);
  const epoch = useRefreshEpoch();
  useEffect(() => {
    let live = true;
    void api.readUsageGroupPolicy().then((outcome) => {
      if (live) {
        setPolicy(outcome);
        setSaved(false);
      }
    });
    return () => {
      live = false;
    };
  }, [api, epoch]);
  return (
    <section className="usage-group-rules" aria-label="Rules for every group">
      <h2>Rules for every group</h2>
      <div className="usage-group-section">
        <p className="helper-text">
          The default limit applies to each group without its own limit, on
          every Assistant, for the UTC month. A limit of 0 refuses every Turn of
          the group. Leave it empty for no default limit. Once a usage group is
          required, the service refuses a Session Token without one, even a
          token made before. Every approved Member can change these rules.
        </p>
        {loaded(policy, "rules", (value) => (
          <PolicyForm
            key={`${value.defaultMonthlyTokenLimit} ${value.required}`}
            api={api}
            policy={value}
            onSaving={() => setSaved(false)}
            onSaved={(next) => {
              setPolicy({ kind: "ok", value: next });
              setSaved(true);
              onSaved();
            }}
          />
        ))}
        {saved && (
          <p className="helper-text" role="status">
            The rules are saved.
          </p>
        )}
      </div>
    </section>
  );
}

export function LimitForm({
  api,
  group,
  onSaved,
}: {
  api: ManagementAPI;
  group: UsageGroup;
  onSaved: (month: UsageGroupMonth) => void;
}) {
  let own: number | null = null;
  if (group.limitSource === "group") {
    own = group.monthlyTokenLimit;
  }
  const [limit, setLimit] = useState(limitText(own));
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function write(next: number | null): Promise<void> {
    setError(undefined);
    setSaving(true);
    const outcome = await api.writeUsageGroupLimit(group.usageGroupID, next);
    setSaving(false);
    if (outcome.kind === "ok") {
      onSaved(outcome.value);
      return;
    }
    setError(failureOf(outcome));
  }

  function save(event: FormEvent): void {
    event.preventDefault();
    const found = tokenLimitError(limit);
    if (found !== undefined) {
      setError(found);
      return;
    }
    void write(Number(limit));
  }

  return (
    <form
      className="usage-group-form"
      aria-label="Limit of this group"
      onSubmit={save}
    >
      <Field label="Own monthly limit (tokens)" error={error}>
        <input
          inputMode="numeric"
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
        />
      </Field>
      <div className="actions">
        <button className="secondary-button" type="submit" disabled={saving}>
          Save limit
        </button>
        {group.limitSource === "group" && (
          <button
            className="quiet"
            type="button"
            disabled={saving}
            onClick={() => void write(null)}
          >
            Use the default
          </button>
        )}
      </div>
    </form>
  );
}
