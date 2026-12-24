import { houseStyleSchema } from "@usewisp/embed-protocol/houseStyle";
import type { HouseStyle, StoredHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Assistant } from "./assistantForm.js";
import { publicLimits } from "./connectSteps.js";
import { Field } from "./formField.js";
import { formatCount } from "./formatting.js";
import { applyRules, rulesToChange } from "./houseStyleSteps.js";
import type { RulesChange } from "./houseStyleSteps.js";
import type { ManagementAPI } from "./managementAPI.js";
import { CountField } from "./numberFields.js";
import { outcomeText } from "./outcomeText.js";
import { Select } from "./select.js";
import { conversationsHint } from "./settingsFields.js";
import { SwitchRow } from "./switchRow.js";
import { useReportUnsavedEdits } from "./unsavedEdits.js";

type Errors = Partial<Record<keyof HouseStyle, string>>;

function errorsOf(style: HouseStyle): Errors {
  const checked = houseStyleSchema.safeParse(style);
  return Object.fromEntries((checked.error?.issues ?? []).map((issue) => [String(issue.path[0]), issue.message]));
}

const shownNames = 8;

function Rules({ api, style }: { api: ManagementAPI; style: HouseStyle }) {
  const [changes, setChanges] = useState<RulesChange[]>();
  const [done, setDone] = useState<number>();
  const [failed, setFailed] = useState<string[]>([]);
  const read = () =>
    rulesToChange(api, style)
      .then(setChanges)
      .catch(() => setChanges(undefined));
  useEffect(() => void read(), [api, style]);

  async function apply(todo: RulesChange[]): Promise<void> {
    setFailed([]);
    setDone(0);
    const left = await applyRules(api, todo, setDone);
    await read();
    setFailed(left);
    setDone(undefined);
  }

  if (!changes) {
    return <p className="house-rules-state">Reading your sites…</p>;
  }
  if (changes.length === 0) {
    return <p className="house-rules-state">All your connected assistants follow these rules.</p>;
  }
  let label = `Write them in ${changes.length} assistants`;
  if (changes.length === 1) {
    label = "Write them in 1 assistant";
  }
  if (done !== undefined) {
    label = `${done} of ${changes.length}…`;
  }
  return (
    <div className="house-rules-state" data-waits="">
      <p>
        <strong>These assistants do not follow the rules above yet.</strong> The rest of their instructions stays as it is.
      </p>
      <ul>
        {changes.slice(0, shownNames).map(({ assistant }) => (
          <li key={assistant.assistantID}>{assistant.document.name}</li>
        ))}
        {changes.length > shownNames && <li>and {changes.length - shownNames} more</li>}
      </ul>
      <button type="button" className="secondary-button" disabled={done !== undefined} onClick={() => void apply(changes)}>
        {label}
      </button>
      {failed.length > 0 && (
        <p className="error" role="alert">
          Not changed, because someone edited them meanwhile or Wisp did not answer: {failed.join(", ")}. Try again.
        </p>
      )}
    </div>
  );
}

const noModel = "";

/*
 * What an Organization that looks after several sites puts on each of them.
 * The name shows in the widget as soon as it is saved. The rules are written
 * into the existing Assistants only when the Member asks for it, and the
 * look and the limit are for new sites.
 */
export function HouseStyleForm({ api, models, monthlyTokenLimit = Infinity }: { api: ManagementAPI; models: Assistant[]; monthlyTokenLimit?: number }) {
  const [stored, setStored] = useState<StoredHouseStyle>();
  const [draft, setDraft] = useState<HouseStyle>();
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function read(): Promise<void> {
    const outcome = await api.readHouseStyle();
    if (outcome.kind !== "ok") {
      setProblem(outcomeText(outcome));
      return;
    }
    setStored(outcome.value);
    setDraft(outcome.value.houseStyle);
  }
  useEffect(() => void read(), [api]);
  const isChanged = stored !== undefined && JSON.stringify(draft) !== JSON.stringify(stored.houseStyle);
  useReportUnsavedEdits(isChanged);

  if (!draft || !stored) {
    return (problem && <p className="error" role="alert">{problem}</p>) || <div className="placeholder" data-size="page" role="status" aria-label="Loading" />;
  }
  const set = <K extends keyof HouseStyle>(key: K, value: HouseStyle[K]) => {
    setNotice(undefined);
    setDraft({ ...draft, [key]: value });
  };

  async function save(event: FormEvent, style: HouseStyle, ifUpdatedAt: string | null): Promise<void> {
    event.preventDefault();
    const found = errorsOf(style);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    setBusy(true);
    setProblem(undefined);
    let written = style;
    if (isGone) {
      written = { ...style, modelAssistantID: null };
    }
    const outcome = await api.writeHouseStyle(written, ifUpdatedAt);
    setBusy(false);
    if (outcome.kind !== "ok") {
      setProblem(outcomeText(outcome));
      return;
    }
    setStored(outcome.value);
    setDraft(outcome.value.houseStyle);
    setNotice("Saved.");
  }

  const isGone = draft.modelAssistantID !== null && !models.some((assistant) => assistant.assistantID === draft.modelAssistantID);
  const options = [{ value: noModel, label: "The look of Wisp" }, ...models.map((assistant) => ({ value: assistant.assistantID, label: assistant.document.name }))];
  const usual = Math.min(publicLimits.tokensPerMonth, monthlyTokenLimit);
  let limit = "";
  if (draft.siteTokensPerMonth !== null) {
    limit = String(draft.siteTokensPerMonth);
  }
  let limitHint = conversationsHint(limit, "a month", `Empty: ${conversationsHint(String(usual), "a month", "").toLowerCase()}`);
  if (Number.isFinite(monthlyTokenLimit)) {
    limitHint = `${limitHint} All your sites together share ${conversationsHint(String(monthlyTokenLimit), "a month", "").toLowerCase()}`;
  }
  return (
    <form className="house-style" aria-label="House style" onSubmit={(event) => void save(event, draft, stored.updatedAt)}>
      <section className="page-section" aria-label="Your name on each site">
        <h2>Your name on each site</h2>
        <p>Visitors read it at the foot of the assistant, on all your sites as soon as you save.</p>
        <div className="field-pair">
          <Field label="Name" error={errors.name}>
            <input maxLength={40} placeholder="Atelier Nord" value={draft.name} onChange={(event) => set("name", event.target.value)} />
          </Field>
          <Field label="Your website" error={errors.address}>
            <input type="url" placeholder="https://ateliernord.example" value={draft.address} onChange={(event) => set("address", event.target.value)} />
          </Field>
        </div>
        <p className="house-footer" aria-label="What visitors read">
          {(draft.name.trim() && `By ${draft.name.trim()}, with WISP`) || "Powered by WISP"}
        </p>
      </section>
      <section className="page-section" aria-label="Rules for every assistant">
        <h2>Rules for every assistant</h2>
        <p>One rule on each line. Wisp adds them to what each assistant already knows how to do.</p>
        <div className="field-pair">
          <Field label="On the sites, with visitors" error={errors.visitorRules}>
            <textarea rows={5} maxLength={4000} placeholder={"Never promise a delivery date.\nFor a quote, lead to the contact page."} value={draft.visitorRules} onChange={(event) => set("visitorRules", event.target.value)} />
          </Field>
          <Field label="In the back offices, with the teams" error={errors.staffRules}>
            <textarea rows={5} maxLength={4000} placeholder={"Never go under 20% margin without asking.\nWrite product texts in a warm tone."} value={draft.staffRules} onChange={(event) => set("staffRules", event.target.value)} />
          </Field>
        </div>
        {!isChanged && <Rules api={api} style={stored.houseStyle} />}
      </section>
      <section className="page-section" aria-label="What a new site starts with">
        <h2>What a new site starts with</h2>
        <div className="field-pair">
          <div className="field">
            <span className="field-label" aria-hidden="true">
              Copy the look of
            </span>
            <Select label="Copy the look of" value={(!isGone && draft.modelAssistantID) || noModel} options={options} onChange={(value) => set("modelAssistantID", value || null)} />
            <p className="field-hint">Its theme, its format, its font and its colors. Never its words or its pictures.</p>
          </div>
          <CountField
            label="Tokens per month, for the visitors of one site"
            hint={limitHint}
            value={limit}
            error={errors.siteTokensPerMonth}
            placeholder={formatCount(usual)}
            onChange={(value) => set("siteTokensPerMonth", Number(value.replaceAll(/\D/g, "")) || null)}
          />
        </div>
        {draft.modelAssistantID !== null && <SwitchRow title="Use the color of each site" text="The rest of the look stays the same everywhere." checked={draft.siteColors} onChange={(checked) => set("siteColors", checked)} />}
      </section>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <div className="install-actions">
        <button type="submit" className="cta-button" disabled={busy || !isChanged}>
          {(busy && "Saving…") || "Save"}
        </button>
        {isChanged && (
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setDraft(stored.houseStyle)}>
            Discard
          </button>
        )}
        {notice && !isChanged && (
          <p className="helper-text" role="status">
            {notice}
          </p>
        )}
      </div>
    </form>
  );
}
