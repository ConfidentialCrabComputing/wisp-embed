import { maxHeaderImageCharacters, maxIconCharacters } from "@usewisp/embed-protocol/installation";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import { themeStyles } from "@usewisp/embed-protocol/themes";
import { ColorField } from "./colorField.js";
import { FormatFields } from "./formatFields.js";
import { Fold } from "./fold.js";
import { Field } from "./formField.js";
import { ImageField } from "./imageField.js";
import { Select } from "./select.js";
import type { SelectOption } from "./select.js";
import { SwitchRow } from "./switchRow.js";
import { AvatarSample, CoverSample, LauncherSample, ThemeTiles } from "./themeLooks.js";

const fonts: SelectOption[] = [
  { value: "notoSans", label: "Noto Sans" },
  { value: "dmSans", label: "DM Sans" },
  { value: "manrope", label: "Manrope" },
  { value: "lora", label: "Lora" },
  { value: "ibmPlexSans", label: "IBM Plex Sans" },
];
const corners: SelectOption[] = [
  { value: "rounded", label: "Rounded" },
  { value: "rounder", label: "Rounder" },
  { value: "soft", label: "Soft" },
  { value: "sharp", label: "Sharp" },
];
const positions: SelectOption[] = [
  { value: "bottomRight", label: "Bottom right" },
  { value: "bottomLeft", label: "Bottom left" },
];
const locales: SelectOption[] = [
  { value: "auto", label: "Visitor's language" },
  { value: "en", label: "English" },
  { value: "fr", label: "French" },
];
const iconTarget = { width: 192, height: 192, maxCharacters: maxIconCharacters };
const coverTarget = { width: 860, height: 520, maxCharacters: maxHeaderImageCharacters };

function Choice({ label, value, options, onChange }: { label: string; value: string; options: SelectOption[]; onChange: (value: string) => void }) {
  return (
    <div className="look-field">
      <span className="field-label">{label}</span>
      <Select label={label} value={value} options={options} onChange={onChange} />
    </div>
  );
}

export function AppearanceFields({ look, errors, disabled, onChange }: { look: Presentation; errors: Record<string, string>; disabled: boolean; onChange: (look: Presentation) => void }) {
  const set = (changes: Partial<Presentation>) => onChange({ ...look, ...changes });
  return (
    <fieldset className="look-fields" disabled={disabled}>
      <section aria-label="Theme">
        <h2>Theme</h2>
        <ThemeTiles value={look.theme} onChange={(theme) => set({ theme, ...themeStyles[theme] })} />
      </section>
      <FormatFields look={look} errors={errors} onChange={set} />
      <section aria-label="Name and welcome">
        <h2>Name and welcome</h2>
        <Field label="Name that visitors see" error={errors.displayName}>
          <input value={look.displayName} maxLength={60} onChange={(event) => set({ displayName: event.target.value })} />
        </Field>
        <Field label="Welcome message" error={errors.welcome}>
          <textarea value={look.welcome} maxLength={400} placeholder={`Hi, I’m ${look.displayName}. What would you like to know?`} onChange={(event) => set({ welcome: event.target.value })} />
        </Field>
        <Field label="Suggested questions" hint="One per line, 4 at most." error={errors.starterQuestions}>
          <textarea value={look.starterQuestions.join("\n")} onChange={(event) => set({ starterQuestions: event.target.value.split("\n") })} />
        </Field>
      </section>
      <section aria-label="More choices">
        <h2>More choices</h2>
        <div className="folds">
          <Fold title="Pictures">
            <div className="look-pair">
              <ImageField label="Picture of the Assistant" preview={<AvatarSample look={look} />} action="Upload" target={iconTarget} removable={look.avatarImage !== ""} onChange={(avatarImage) => set({ avatarImage })} onRemove={() => set({ avatarImage: "" })} />
              <ImageField label="Icon of the button" preview={<LauncherSample look={look} />} action="Upload" target={iconTarget} removable={look.launcherImage !== ""} onChange={(launcherImage) => set({ launcherImage })} onRemove={() => set({ launcherImage: "" })} />
            </div>
            <ImageField
              label="Picture at the top"
              preview={<CoverSample look={look} />}
              action="Upload"
              target={coverTarget}
              hint="It folds away after the first message."
              removable={look.headerImage !== "none"}
              onChange={(headerImage) => set({ headerImage })}
              onRemove={() => set({ headerImage: "none" })}
            />
            {look.headerImage !== "theme" && (
              <button type="button" className="look-remove" onClick={() => set({ headerImage: "theme" })}>
                Use the picture of the theme
              </button>
            )}
          </Fold>
          <Fold title="Colors, font and corners">
            <div className="look-pair">
              <ColorField label="Main color" value={look.accent} onChange={(accent) => set({ accent })} />
              <ColorField label="Top of the chat" value={look.headerColor} onChange={(headerColor) => set({ headerColor })} />
              <ColorField label="Background" value={look.background} onChange={(background) => set({ background })} />
              <ColorField label="Messages of the Assistant" value={look.assistantMessage} onChange={(assistantMessage) => set({ assistantMessage })} />
              <ColorField label="Messages of the visitor" value={look.visitorMessage} onChange={(visitorMessage) => set({ visitorMessage })} />
            </div>
            <p className="field-hint">The color of the text adjusts by itself, so that it stays readable.</p>
            <div className="look-pair">
              <Choice label="Font" value={look.font} options={fonts} onChange={(font) => set({ font: font as Presentation["font"] })} />
              <Choice label="Corners" value={look.corners} options={corners} onChange={(shape) => set({ corners: shape as Presentation["corners"] })} />
            </div>
          </Fold>
          <Fold title="Position, language and contact" hasError={errors.helpURL !== undefined}>
            <div className="look-pair">
              <Choice label="Position" value={look.position} options={positions} onChange={(position) => set({ position: position as Presentation["position"] })} />
              <Choice label="Language" value={look.locale} options={locales} onChange={(locale) => set({ locale: locale as Presentation["locale"] })} />
            </div>
            <Field label="Where visitors reach a person" hint="A page, an email or a phone number." error={errors.helpURL}>
              <input value={look.helpURL} placeholder="https://…, mailto:… or tel:…" onChange={(event) => set({ helpURL: event.target.value })} />
            </Field>
            <SwitchRow title="Give it a page of its own" text="To share as a link or a QR code. Anyone with the link can use it, within the same limits." checked={look.ownPage} onChange={(ownPage) => set({ ownPage })} />
          </Fold>
          <Fold title="What it reads on the page" hasError={errors.pageSelector !== undefined}>
            <SwitchRow title="Read the page the visitor has open" text="Only when they send a question. Forms, carts, checkout and account pages are never read, and the visitor can turn it off." checked={look.readPage} onChange={(readPage) => set({ readPage })} />
            {look.readPage && (
              <Field label="Part of the page to read" hint="A CSS selector. Leave it empty for the main content." error={errors.pageSelector}>
                <input value={look.pageSelector} placeholder=".product" onChange={(event) => set({ pageSelector: event.target.value })} />
              </Field>
            )}
          </Fold>
        </div>
      </section>
    </fieldset>
  );
}
