const checks = [
  {
    label: "TEE quote",
    detail: "Intel TDX quote over this channel's key and a fresh nonce",
  },
  {
    label: "Intel collateral",
    detail: "Intel signatures, QE Identity, CRLs and an up-to-date TCB",
  },
  { label: "MRTD", detail: "measured virtual firmware of the enclave" },
  {
    label: "Compose hash",
    detail: "the exact service configuration that runs",
  },
  {
    label: "App ID · Image digest",
    detail: "against Wisp's signed Embed pins",
  },
];

/* The SDK opens a channel only after every check passes, so "connected" with verification on means all of them held. */
function checkState(verified: boolean, connected: boolean): string {
  if (!verified) {
    return "not checked here";
  }
  if (connected) {
    return "verified";
  }
  return "waiting for the channel";
}

export function PrivacyPanel({ product, verified, connected }: { product: string; verified: boolean; connected: boolean }) {
  return (
    <div className="wisp-privacy">
      <div className="wisp-privacy-hero">
        <div className="wisp-privacy-eyebrow">Private by Wisp</div>
        <h3>AI that keeps your secrets.</h3>
        <p>Your messages are encrypted in this browser and opened only inside a hardware enclave. {product}, Wisp and the model provider cannot read your conversations.</p>
      </div>
      {!verified && (
        <div className="wisp-privacy-notice">
          <strong>Local demo: verification is off.</strong> The service runs on this laptop with a simulated quote, so this widget checks nothing and shows nothing as verified. A production deployment runs every check below
          before the first message.
        </div>
      )}
      {verified && (
        <div className="wisp-privacy-notice">
          <strong>This browser checks the enclave itself.</strong> Before the first message leaves the page, the widget runs every check below. If one fails, nothing is sent.
        </div>
      )}
      <ul className="wisp-attestation">
        {checks.map((check) => (
          <li key={check.label}>
            <div>
              <div className="wisp-attestation-label">{check.label}</div>
              <div className="wisp-attestation-detail">{check.detail}</div>
            </div>
            <span className="wisp-attestation-state">{checkState(verified, connected)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
