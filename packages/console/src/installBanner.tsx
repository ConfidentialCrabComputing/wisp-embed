import type { InstallState, NextStep } from "./siteState.js";

const actions: Partial<Record<NextStep, string>> = {
  publish: "Open Appearance",
  turnOn: "Turn it on",
  enable: "Turn it on there",
  allow: "Allow this address",
};

/** The first line of Install: whether it is live, and else the one button that brings it closer. isOpen says that visitors can use it now, which a Member can always stop. */
export function InstallBanner({ state, isOpen, isBusy, isEdited, onNext, onPause }: { state: InstallState; isOpen: boolean; isBusy: boolean; isEdited: boolean; onNext: (step: NextStep) => void; onPause: () => void }) {
  const { next } = state;
  const action = next && actions[next];
  const mustSave = next === "turnOn" && isEdited;
  return (
    <section className="state-banner" data-tone={state.tone} aria-label="State">
      <div>
        <h2>{state.title}</h2>
        <p>{(mustSave && "Save or discard your changes before you turn it on.") || state.text}</p>
      </div>
      <div className="state-actions">
        {isOpen && (
          <button type="button" className="outline-button" disabled={isBusy} onClick={onPause}>
            Pause it
          </button>
        )}
        {next && action && (
          <button type="button" className="cta-button" disabled={isBusy || mustSave} onClick={() => onNext(next)}>
            {action}
          </button>
        )}
      </div>
    </section>
  );
}
