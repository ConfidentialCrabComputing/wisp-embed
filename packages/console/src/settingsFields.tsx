import { AccessSummary, ConversationReaders } from "./assistantAccess.js";
import { capWarning } from "./assistantForm.js";
import type { Assistant, Draft, FieldErrors, Model } from "./assistantForm.js";
import { ClientToolsFields } from "./clientToolsFields.js";
import { conversationsIn, tokensPerConversation } from "./connectSteps.js";
import { Field } from "./formField.js";
import { Fold } from "./fold.js";
import { formatCount } from "./formatting.js";
import { CountField, QuantityField } from "./numberFields.js";
import { actsOnPage, withoutPageActions, withPageActions } from "./pageActions.js";
import { keepingUnits } from "./quantity.js";
import type { Unit } from "./quantity.js";
import { SwitchRow } from "./switchRow.js";
import { VoiceAndFilesFields, voiceAndFilesFields, voiceAndFilesSummary } from "./voiceAndFilesFields.js";

const days: Unit = { label: "days", size: 1_440 };

export function conversationsHint(tokens: string, period: string, empty: string): string {
  const count = Number(tokens);
  if (tokens.trim() === "") {
    return empty;
  }
  if (!Number.isInteger(count) || count < 1) {
    return "";
  }
  if (count < tokensPerConversation) {
    return `Less than one conversation ${period}.`;
  }
  const conversations = conversationsIn(count);
  if (conversations === 1) {
    return `About 1 conversation ${period}.`;
  }
  return `About ${formatCount(conversations)} conversations ${period}.`;
}

function AllowedAddresses({ draft, error, hint, onChange }: { draft: Draft; error: string | undefined; hint: string; onChange: (value: string) => void }) {
  return (
    <Field label="Allowed addresses, one per line" hint={hint} error={error}>
      <textarea value={draft.allowedOrigins} spellCheck={false} placeholder="https://shop.example" onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

export function SettingsFields({ assistant, draft, saved, models, errors, isBusy, onChange }: { assistant: Assistant | undefined; draft: Draft; saved: Draft; models: Model[]; errors: FieldErrors; isBusy: boolean; onChange: (draft: Draft) => void }) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => onChange({ ...draft, [key]: value });
  const isPublic = draft.access === "noBackend";
  const hasError = (...fields: string[]) => Object.keys(errors).some((field) => fields.some((name) => field === name || field.startsWith(`${name}.`)));
  const outputTokens = models.find((model) => model.modelID === draft.model)?.outputTokens;
  let [everyone, person, emptyLimit, emptyHint] = ["for everyone", "person", "No limit", "Leave it empty for no limit."];
  if (isPublic) {
    [everyone, person, emptyLimit, emptyHint] = ["for all visitors", "visitor", "Required", "Nobody signs in, so this is what caps your spending."];
  }
  let atOnce = "No limit";
  if (draft.concurrentTurns.trim() !== "") {
    atOnce = `${draft.concurrentTurns} answers at once`;
  }
  const hasPageActions = actsOnPage(draft);
  const changePageActions = (isOn: boolean) => {
    if (isOn) {
      onChange(withPageActions(draft, saved));
      return;
    }
    onChange(withoutPageActions(draft));
  };
  const areAddressesFolded = isPublic && assistant !== undefined;
  return (
    <>
      <section className="page-section" aria-label="Spending limits">
        <h2>Spending limits</h2>
        <p>When a limit is reached, it stops answering until the next day or month. Every word it reads or writes uses tokens.</p>
        <div className="field-trio">
          <CountField label={`Tokens per day, ${everyone}`} hint={conversationsHint(draft.tokensPerDay, "a day", emptyHint)} value={draft.tokensPerDay} error={errors.tokensPerDay} warning={capWarning(draft.tokensPerDay, outputTokens)} placeholder={emptyLimit} onChange={(value) => set("tokensPerDay", value)} />
          <CountField label={`Tokens per month, ${everyone}`} hint={conversationsHint(draft.tokensPerMonth, "a month", emptyHint)} value={draft.tokensPerMonth} error={errors.tokensPerMonth} warning={capWarning(draft.tokensPerMonth, outputTokens)} placeholder={emptyLimit} onChange={(value) => set("tokensPerMonth", value)} />
          <CountField label={`Tokens per ${person} per day`} hint={conversationsHint(draft.tokensPerEndUserPerDay, "a day", "")} value={draft.tokensPerEndUserPerDay} error={errors.tokensPerEndUserPerDay} onChange={(value) => set("tokensPerEndUserPerDay", value)} />
        </div>
      </section>
      <section className="page-section" aria-label="Conversations">
        <h2>Conversations</h2>
        <div className="field-pair">
          <QuantityField label="Delete a conversation after" hint="Counted from its last message." units={keepingUnits} emptyUnit={days} value={draft.retentionMinutes} error={errors.retentionMinutes} disabled={isBusy} onChange={(value) => set("retentionMinutes", value)} />
        </div>
        <ConversationReaders access={draft.access} />
      </section>
      {isPublic && (
        <section className="page-section" aria-label="What it may do">
          <h2>What it may do</h2>
          <SwitchRow title="Let it act on the page" text="It opens pages, points at things, fills forms and presses a button once the visitor agrees. It never pays, orders or deletes. Off, it only answers." checked={hasPageActions} onChange={changePageActions} />
        </section>
      )}
      {!areAddressesFolded && (
        <section className="page-section" aria-label="Where it can be used">
          <h2>Where it can be used</h2>
          <AllowedAddresses draft={draft} error={errors.allowedOrigins} hint="Only pages on these exact addresses can use it. Add staging and production separately." onChange={(value) => set("allowedOrigins", value)} />
        </section>
      )}
      {assistant && !isPublic && <AccessSummary access={draft.access} />}
      <section className="page-section" aria-label="More settings">
        <h2>More settings</h2>
        <div className="folds">
          <Fold title="Voice and files" summary={voiceAndFilesSummary(draft)} hasError={hasError(...voiceAndFilesFields)}>
            <VoiceAndFilesFields assistant={assistant} draft={draft} errors={errors} isBusy={isBusy} everyone={everyone} onChange={onChange} />
          </Fold>
          <Fold title="Busy hours and lost connections" summary={atOnce} hasError={hasError("concurrentTurns", "concurrentTurnsPerEndUser", "cancelOnDisconnect")}>
            <div className="field-pair">
              <CountField label={`Answers at the same time, ${everyone}`} hint={emptyHint} value={draft.concurrentTurns} error={errors.concurrentTurns} placeholder={emptyLimit} onChange={(value) => set("concurrentTurns", value)} />
              <CountField label={`Answers at the same time, per ${person}`} hint="100 at most." value={draft.concurrentTurnsPerEndUser} error={errors.concurrentTurnsPerEndUser} onChange={(value) => set("concurrentTurnsPerEndUser", value)} />
            </div>
            <SwitchRow
              title="Stop an answer when the page is gone"
              text="It stops 5 seconds after the page closes, reloads or leaves the conversation, unless the page comes back in time. Off, the answer goes on and the page can show it later."
              checked={draft.cancelOnDisconnect}
              error={errors.cancelOnDisconnect}
              onChange={(checked) => set("cancelOnDisconnect", checked)}
            />
          </Fold>
          <Fold title="Client Tools" summary={formatCount(draft.clientTools.length)} hasError={hasError("clientTools")}>
            <ClientToolsFields tools={draft.clientTools} errors={errors} onChange={(tools) => set("clientTools", tools)} />
          </Fold>
          {areAddressesFolded && (
            <Fold title="Allowed addresses" summary={formatCount(draft.allowedOrigins.split("\n").filter((line) => line.trim() !== "").length)} hasError={hasError("allowedOrigins")}>
              <AllowedAddresses draft={draft} error={errors.allowedOrigins} hint="A site you add in Install is added here too. Its script stops working when you remove its address." onChange={(value) => set("allowedOrigins", value)} />
            </Fold>
          )}
        </div>
      </section>
    </>
  );
}
