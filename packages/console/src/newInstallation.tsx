import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { defaultPresentation, presentationSchema } from "@usewisp/embed-protocol/installation";
import type { Installation } from "@usewisp/embed-protocol/installation";
import { capWarning } from "./assistantForm.js";
import type { Assistant, Model } from "./assistantForm.js";
import { Field } from "./formField.js";
import { inHouseLook, readHouse } from "./houseLook.js";
import type { House } from "./houseLook.js";
import { withHouseRules } from "./houseRules.js";
import { emptyAnswers, originOf, publicDocument } from "./installPreset.js";
import type { PublicAssistantAnswers } from "./installPreset.js";
import type { ManagementAPI } from "./managementAPI.js";
import { ChoiceTiles } from "./methodTiles.js";
import { CountField } from "./numberFields.js";
import { Select } from "./select.js";
import { conversationsHint } from "./settingsFields.js";
import { outcomeText } from "./outcomeText.js";

type Source = "new" | "existing";

const numberFields = ["tokensPerDay", "tokensPerMonth", "tokensPerVisitor", "concurrentTurns", "retentionDays"] as const;

const numberLabels: Record<(typeof numberFields)[number], string> = {
  tokensPerDay: "Tokens per day, for all visitors",
  tokensPerMonth: "Tokens per month, for all visitors",
  tokensPerVisitor: "Tokens per visitor per day",
  concurrentTurns: "Answers at the same time",
  retentionDays: "Days before a conversation is deleted",
};

const periods: Partial<Record<(typeof numberFields)[number], string>> = { tokensPerDay: "a day", tokensPerMonth: "a month", tokensPerVisitor: "a day" };

export function NewInstallation({ api, assistants, models, onCreated, onCancel }: { api: ManagementAPI; assistants: Assistant[]; models: Model[]; onCreated: (installation: Installation) => void; onCancel: () => void }) {
  const usable = assistants.filter((assistant) => assistant.document.access === "noBackend");
  const [source, setSource] = useState<Source>("new");
  const [address, setAddress] = useState("");
  const [answers, setAnswers] = useState(emptyAnswers);
  const [chosenID, setChosenID] = useState(usable[0]?.assistantID ?? "");
  const [made, setMade] = useState<Assistant>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [house, setHouse] = useState<House>();
  const readStyle = async () => {
    const read = await readHouse(api);
    setHouse(read);
    return read;
  };
  useEffect(() => {
    void readStyle()
      .then(({ style }) => {
        const { siteTokensPerMonth: most } = style;
        if (most !== null) {
          setAnswers((current) => ({ ...current, tokensPerMonth: String(most), tokensPerDay: String(Math.min(most, Number(current.tokensPerDay))) }));
        }
      })
      .catch(() => undefined);
  }, [api]);
  const model = models.find((entry) => entry.default) ?? models[0];
  const corrected = (field: string) => setErrors((shown) => Object.fromEntries(Object.entries(shown).filter(([name]) => name !== field)));
  const set = (field: keyof PublicAssistantAnswers, value: string | boolean) => {
    setAnswers((current) => ({ ...current, [field]: value }));
    corrected(field);
  };

  function problems(): Record<string, string> {
    const found: Record<string, string> = {};
    if (!originOf(address)) {
      found.address = "Enter the address of the site: https://…, or http://localhost with its port.";
    }
    if (source === "existing") {
      return found;
    }
    if (!answers.name.trim()) {
      found.name = "Enter the name of the site.";
    }
    if (!answers.purpose.trim()) {
      found.purpose = "Say what the Assistant helps with.";
    }
    const { helpURL } = presentationSchema.shape;
    if (!helpURL.safeParse(answers.helpURL).success) {
      found.helpURL = "Write an https://, mailto: or tel: address.";
    }
    for (const field of numberFields) {
      if (!Number.isInteger(Number(answers[field])) || Number(answers[field]) < 1) {
        found[field] = "Enter a whole number, 1 or more.";
      }
    }
    return found;
  }

  async function assistantFor(origin: string): Promise<Assistant | undefined> {
    let assistant = made ?? usable.find((entry) => entry.assistantID === chosenID);
    if (source === "new" && !made) {
      let style: House;
      try {
        style = house ?? (await readStyle());
      } catch (error) {
        setFailure(String((error as Error).message));
        return undefined;
      }
      const document = publicDocument(answers, origin, model?.modelID ?? "");
      const created = await api.createAssistant({ ...document, prompt: { ...document.prompt, template: withHouseRules(document.prompt.template, style.style.visitorRules) } });
      if (created.kind !== "ok") {
        setFailure(outcomeText(created));
        return undefined;
      }
      setMade(created.value);
      const look = inHouseLook({ ...defaultPresentation(answers.name), helpURL: answers.helpURL.trim() }, style.look);
      const saved = await api.saveAppearance(created.value.assistantID, look, null);
      if (saved.kind !== "ok") {
        setFailure(outcomeText(saved));
      }
      return created.value;
    }
    if (assistant && !assistant.document.allowedOrigins.includes(origin)) {
      const document = { ...assistant.document, allowedOrigins: [...assistant.document.allowedOrigins, origin] };
      const extended = await api.replaceAssistant(assistant.assistantID, document, assistant.updatedAt);
      if (extended.kind !== "ok") {
        setFailure(outcomeText(extended));
        return undefined;
      }
      assistant = extended.value;
    }
    return assistant;
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const found = problems();
    setErrors(found);
    setFailure(undefined);
    const origin = originOf(address);
    if (Object.keys(found).length > 0 || !origin) {
      return;
    }
    setBusy(true);
    const assistant = await assistantFor(origin);
    if (assistant) {
      const created = await api.createInstallation({ assistantID: assistant.assistantID, siteOrigin: origin });
      if (created.kind === "ok") {
        onCreated(created.value);
        return;
      }
      setFailure(outcomeText(created));
    }
    setBusy(false);
  }

  let submitLabel = "Add the site";
  if (busy) {
    submitLabel = "Adding…";
  }
  const cap = (value: string) => capWarning(value, model?.outputTokens);
  return (
    <form className="install-form" noValidate aria-label="New installation" onSubmit={(event) => void submit(event)}>
      <h1>Add a site</h1>
      <p className="helper-text">For a WordPress site, with or without a shop, you have nothing to fill in here: in its WordPress, open Wisp and press Connect to Wisp. This page is for any other site.</p>
      <Field label="Address of the site" hint="Only this exact address can show the Assistant. Add staging and production separately." error={errors.address}>
        <input
          value={address}
          placeholder="https://shop.example or http://localhost:3000"
          onChange={(event) => {
            setAddress(event.target.value);
            corrected("address");
          }}
        />
      </Field>
      <ChoiceTiles<Source>
        label="Assistant"
        value={source}
        onChange={setSource}
        choices={[
          { key: "new", title: "Create an Assistant", detail: "Best for one shop: it gets its own instructions, files and spending limits." },
          { key: "existing", title: "Use one you have", detail: "The sites share its files and spending limits, and never their conversations." },
        ]}
      />
      {source === "existing" && usable.length === 0 && (
        <p className="helper-text">You have no Assistant for visitors yet. One for people who sign in cannot change: create one here.</p>
      )}
      {source === "existing" && usable.length > 0 && (
        <Select label="Assistant to use" value={chosenID} options={usable.map((assistant) => ({ value: assistant.assistantID, label: assistant.document.name }))} onChange={setChosenID} />
      )}
      {source === "new" && (
        <>
          <Field label="Name of the shop" error={errors.name}>
            <input value={answers.name} onChange={(event) => set("name", event.target.value)} />
          </Field>
          <Field label="What does it sell, and what should the Assistant help with?" error={errors.purpose}>
            <textarea value={answers.purpose} onChange={(event) => set("purpose", event.target.value)} />
          </Field>
          <Field label="Questions it should decline" hint="One per line. Optional." error={undefined}>
            <textarea value={answers.declined} onChange={(event) => set("declined", event.target.value)} />
          </Field>
          <Field label="Where visitors reach a person" hint="A page, an email or a phone number. Optional." error={errors.helpURL}>
            <input value={answers.helpURL} placeholder="https://…, mailto:… or tel:…" onChange={(event) => set("helpURL", event.target.value)} />
          </Field>
          <label className="install-check">
            <input type="checkbox" checked={answers.compatibility} onChange={(event) => set("compatibility", event.target.checked)} />
            <span>It may say that two products are compatible. I have reviewed its answers on real examples.</span>
          </label>
          <fieldset className="limits">
            <legend>Spending limits</legend>
            {numberFields.map((field) => {
              let warning: string | undefined;
              let hint: string | undefined;
              const period = periods[field];
              if (period) {
                warning = cap(answers[field]);
                hint = conversationsHint(answers[field], period, "");
              }
              return <CountField key={field} label={numberLabels[field]} hint={hint} error={errors[field]} warning={warning} value={answers[field]} onChange={(value) => set(field, value)} />;
            })}
          </fieldset>
          <p className="helper-text">A visitor can clear their browser and start again, so only the limits for all visitors cap your spending. It takes text only.</p>
        </>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <div className="install-actions">
        <button type="submit" className="cta-button" disabled={busy || (source === "existing" && !chosenID) || (source === "new" && !model)}>
          {submitLabel}
        </button>
        <button type="button" className="secondary-button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
