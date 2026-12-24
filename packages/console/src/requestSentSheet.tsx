import { useState } from "react";
import { useCopy } from "./clipboard.js";
import { useConnecting } from "./connectRequest.js";

function SheetRow({ label, value }: { label: string; value: string }) {
  const { label: copyLabel, copy } = useCopy(value);
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <code>{value}</code>
      </dd>
      <button
        className="secondary-button"
        aria-label={`Copy ${label}`}
        onClick={() => void copy()}
      >
        {copyLabel}
      </button>
    </div>
  );
}

export function HiddenSecret({
  value,
  onReveal,
}: {
  value: string;
  onReveal: () => void;
}) {
  const [shown, setShown] = useState(false);
  const { label, copy } = useCopy(value);
  if (!shown) {
    return (
      <button
        className="secret-panel-value secret-hidden"
        onClick={() => {
          setShown(true);
          onReveal();
        }}
      >
        <code aria-hidden="true">{value}</code>
        <span className="secret-reveal">Click to reveal</span>
      </button>
    );
  }
  return (
    <div className="secret-panel-value secret-shown">
      <code>{value}</code>
      <button className="secondary-button" onClick={() => void copy()}>
        {label}
      </button>
    </div>
  );
}

export function RequestSentSheet({
  organizationID,
  fingerprint,
  apiKey,
  onContinue,
}: {
  organizationID: string;
  fingerprint: string;
  apiKey: string;
  onContinue: () => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const connecting = useConnecting();
  if (connecting) {
    return (
      <section className="wizard-stage" aria-label="Organization requested">
        <h2>Your request is at Wisp</h2>
        <p className="helper-text">
          Send these two lines to your contact at Wisp. They show that the
          request comes from you.
        </p>
        <dl className="request-sheet">
          <SheetRow label="Organization ID" value={organizationID} />
          <SheetRow label="Key fingerprint" value={fingerprint} />
        </dl>
        <details>
          <summary>For a developer only: your first API key</summary>
          <p className="helper-text">
            {connecting.siteName} does not need it. It shows once, and you can
            make another one later.
          </p>
          <HiddenSecret value={apiKey} onReveal={() => setRevealed(true)} />
        </details>
        <div className="actions">
          <button className="cta-button" onClick={onContinue}>
            Continue
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="wizard-stage" aria-label="Organization requested">
      <h2>Organization requested</h2>
      <p className="helper-text">
        Wisp reviews the request. Send it the key fingerprint over a channel you
        trust: Wisp compares it before it approves.
      </p>
      <dl className="request-sheet">
        <SheetRow label="Organization ID" value={organizationID} />
        <SheetRow label="Key fingerprint" value={fingerprint} />
      </dl>
      <div className="secret-panel">
        <div className="secret-panel-head">
          <strong>Your first API key</strong>
          <span>Shown once</span>
        </div>
        <p>
          Copy it now into your backend&apos;s secret store. It works once Wisp
          approves the Organization.
        </p>
        <HiddenSecret value={apiKey} onReveal={() => setRevealed(true)} />
      </div>
      <div className="actions">
        <button
          className="cta-button"
          disabled={!revealed}
          onClick={onContinue}
        >
          Continue
        </button>
      </div>
    </section>
  );
}
