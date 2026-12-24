import { promptVariables } from "./assistantForm.js";
import type { Assistant, Draft, FieldErrors, Model } from "./assistantForm.js";
import { Field } from "./formField.js";
import { formatDateTime } from "./formatting.js";
import { modelLabel, regionLabel } from "./modelLabels.js";
import { Select } from "./select.js";

function ModelMoved({ assistant, models, isBusy, onKeep }: { assistant: Assistant; models: Model[]; isBusy: boolean; onKeep: () => void }) {
  const withdrawal = assistant.modelWithdrawal;
  if (!withdrawal) {
    return null;
  }
  const label = modelLabel(models, assistant.document.model);
  return (
    <section className="state-banner" data-tone="info" aria-label="The model changed">
      <div>
        <h2>It now uses {label}</h2>
        <p role="status">
          Model {withdrawal.previousModelID} was withdrawn on {formatDateTime(withdrawal.movedAt)}. This Assistant now uses {label}. Keep it, or choose another one below.
        </p>
      </div>
      <button type="button" className="outline-button" disabled={isBusy} onClick={onKeep}>
        Keep {label}
      </button>
    </section>
  );
}

const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

function modelHint(model: Model | undefined): string {
  if (!model) {
    return "";
  }
  const price = `${dollars.format(model.price.usdPerMillionInputTokens)} per million tokens it reads, ${dollars.format(model.price.usdPerMillionOutputTokens)} it writes.`;
  const regions = regionLabel(model);
  if (regions === "") {
    return price;
  }
  return `${price} Runs in ${regions}.`;
}

function modelPrice(model: Model): string {
  return `${dollars.format(model.price.usdPerMillionInputTokens)} / ${dollars.format(model.price.usdPerMillionOutputTokens)}`;
}

export function InstructionsFields({ assistant, draft, models, errors, isBusy, onChange, onKeepModel }: { assistant: Assistant | undefined; draft: Draft; models: Model[]; errors: FieldErrors; isBusy: boolean; onChange: (draft: Draft) => void; onKeepModel: () => void }) {
  const variables = promptVariables(draft.template);
  const isPublic = draft.access === "noBackend";
  let nameHint = "The name your team sees in this Console.";
  if (isPublic) {
    nameHint = "The name your team sees. Visitors see the one in Appearance.";
  }
  let variableText = "Write {{name}} where your server should fill in something about the person.";
  if (variables.length > 0) {
    variableText = `Your server fills in: ${variables.join(", ")}.`;
  }
  const options = models.map((model) => ({ value: model.modelID, label: model.label, detail: modelPrice(model) }));
  if (!models.some((model) => model.modelID === draft.model)) {
    options.unshift({ value: draft.model, label: draft.model, detail: "" });
  }
  return (
    <>
      {assistant && <ModelMoved assistant={assistant} models={models} isBusy={isBusy} onKeep={onKeepModel} />}
      {errors.form && (
        <p className="error" role="alert">
          {errors.form}
        </p>
      )}
      <div className="field-pair">
        <Field label="Name" hint={nameHint} error={errors.name}>
          <input value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} />
        </Field>
        <div className="field">
          <span className="field-label" aria-hidden="true">
            Model
          </span>
          <Select label="Model" value={draft.model} options={options} disabled={isBusy} onChange={(model) => onChange({ ...draft, model })} />
          {errors.model && (
            <p className="field-error" role="alert">
              {errors.model}
            </p>
          )}
          {!errors.model && <p className="field-hint">{modelHint(models.find((model) => model.modelID === draft.model))}</p>}
        </div>
      </div>
      <Field label="Instructions" error={errors.template}>
        <textarea className="instructions-text" value={draft.template} onChange={(event) => onChange({ ...draft, template: event.target.value })} />
      </Field>
      {!isPublic && (
        <p className="field-hint" aria-label="Prompt Variables">
          {variableText}
        </p>
      )}
      <aside className="info-panel" aria-label="What to write">
        <h3>What to write</h3>
        <ul>
          <li>Who it helps, and with what.</li>
          <li>What it must not answer, and where to send people then.</li>
          <li>The tone you want.</li>
        </ul>
        <p>Facts such as prices, hours and rules go in Knowledge.</p>
      </aside>
    </>
  );
}
