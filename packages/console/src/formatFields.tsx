import type { Presentation } from "@usewisp/embed-protocol/installation";
import { formatNames } from "@usewisp/embed-protocol/themes";
import type { FormatName } from "@usewisp/embed-protocol/themes";
import { Field } from "./formField.js";
import { Select } from "./select.js";

const formats: Record<FormatName, { title: string; detail: string }> = {
  bubble: { title: "Bubble", detail: "A round button in a corner. Works on every site." },
  teaser: { title: "Bubble with a message", detail: "The bubble says what it is for. The message goes away once closed or opened." },
  bar: { title: "Question bar", detail: "A field at the bottom of the page. It rises above cookie banners and mobile menus." },
  side: { title: "Side panel", detail: "A tab on the edge opens a full-height panel over the page." },
  block: { title: "Block in the page", detail: "A card inside the content. Pages without a place for it get the bubble." },
  search: { title: "Search", detail: "Opens from the site's search button, from its own button or with the / key." },
};

const places = [
  { value: "after", label: "After it" },
  { value: "before", label: "Before it" },
  { value: "inside", label: "Inside it, at the end" },
];

function Sketch({ format }: { format: FormatName }) {
  return (
    <span className={`format-sketch ${format}`} aria-hidden="true">
      <i />
      <i />
      <b />
      {format === "teaser" && <u />}
    </span>
  );
}

export function FormatFields({ look, errors, onChange }: { look: Presentation; errors: Record<string, string>; onChange: (changes: Partial<Presentation>) => void }) {
  const { format } = look;
  const withField = format === "bar" || format === "block" || format === "search";
  return (
    <section aria-label="Format">
      <h2>Format</h2>
      <div className="format-tiles" role="radiogroup" aria-label="Format">
        {formatNames.map((name) => (
          <button key={name} type="button" role="radio" aria-checked={format === name} aria-label={formats[name].title} onClick={() => onChange({ format: name })}>
            <Sketch format={name} />
            {formats[name].title}
          </button>
        ))}
      </div>
      <p className="field-hint">{formats[format].detail}</p>
      {format === "teaser" && (
        <Field label="Message beside the bubble" error={errors.teaser}>
          <input value={look.teaser} maxLength={120} placeholder="Need a hand? Ask me anything about this page." onChange={(event) => onChange({ teaser: event.target.value })} />
        </Field>
      )}
      {format === "block" && (
        <>
          <Field label="Title of the block" error={errors.blockTitle}>
            <input value={look.blockTitle} maxLength={80} placeholder="A question about this page?" onChange={(event) => onChange({ blockTitle: event.target.value })} />
          </Field>
          <Field label="Place in the page" hint="A CSS selector. Leave it empty to let it find one." error={errors.blockTarget}>
            <input value={look.blockTarget} placeholder=".product-price" onChange={(event) => onChange({ blockTarget: event.target.value })} />
          </Field>
          {look.blockTarget !== "" && (
            <div className="look-field">
              <span className="field-label">Where the block goes</span>
              <Select label="Where the block goes" value={look.blockPlace} options={places} onChange={(place) => onChange({ blockPlace: place as Presentation["blockPlace"] })} />
            </div>
          )}
          {look.blockTarget === "" && <p className="field-hint">It goes after the purchase form of WooCommerce and Shopify pages, and otherwise at the end of the main content.</p>}
        </>
      )}
      {format === "search" && (
        <>
          <Field label="Search button of the site" hint="A CSS selector, optional." error={errors.searchTarget}>
            <input value={look.searchTarget} placeholder=".header-search" onChange={(event) => onChange({ searchTarget: event.target.value })} />
          </Field>
          <p className="field-hint">A click on it opens the assistant instead of the site&apos;s own search. The button in the corner stays.</p>
        </>
      )}
      {withField && (
        <Field label="Text in the empty field" error={errors.placeholder}>
          <input value={look.placeholder} maxLength={80} placeholder="Ask a question…" onChange={(event) => onChange({ placeholder: event.target.value })} />
        </Field>
      )}
    </section>
  );
}
