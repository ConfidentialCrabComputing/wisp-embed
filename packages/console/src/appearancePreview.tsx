import { useEffect, useRef, useState } from "react";
import type { Presentation } from "@usewisp/embed-protocol/installation";

type Device = "desktop" | "mobile";
type Screen = "closed" | "welcome" | "conversation";

function Switch<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="look-switch" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

/*
 * The panel host's preview page, which draws a site with the real closed
 * widget and the production panel, and sample content. The look being edited
 * is sent to it, here and in the full-size window; nothing comes back. simple
 * is the phone only, open, for a person who sees it for the first time.
 */
export function AppearancePreview({ panelBase, look, simple = false }: { panelBase: string; look: Presentation; simple?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const full = useRef<Window | null>(null);
  const [device, setDevice] = useState<Device>("mobile");
  const [screen, setScreen] = useState<Screen>(() => {
    if (simple) {
      return "welcome";
    }
    return "closed";
  });
  const [ready, setReady] = useState(0);
  const url = `${panelBase}/preview`;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const known = event.source !== null && (event.source === frame.current?.contentWindow || event.source === full.current);
      if (known && (event.data as { kind?: unknown } | null)?.kind === "wispPreviewReady") {
        setReady((count) => count + 1);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  useEffect(() => {
    if (ready === 0) {
      return;
    }
    const message = { kind: "wispPreview", presentation: look, state: screen };
    const { origin } = new URL(panelBase);
    frame.current?.contentWindow?.postMessage(message, origin);
    if (full.current && !full.current.closed) {
      full.current.postMessage(message, origin);
    }
  }, [ready, look, screen, panelBase]);
  return (
    <section className="look-preview" aria-label="Preview">
      {!simple && <div className="look-preview-bar">
        <h2>Preview</h2>
        <Switch
          label="Device"
          value={device}
          options={[
            { value: "desktop", label: "Desktop" },
            { value: "mobile", label: "Mobile" },
          ]}
          onChange={(next) => {
            setReady(0);
            setDevice(next);
          }}
        />
        <button
          type="button"
          className="outline-button"
          onClick={() => {
            full.current = window.open(url, "wispPreview");
          }}
        >
          Full size
        </button>
      </div>}
      <Switch
        label="Screen"
        value={screen}
        options={[
          { value: "closed", label: "Closed" },
          { value: "welcome", label: "Open" },
          { value: "conversation", label: "Conversation" },
        ]}
        onChange={setScreen}
      />
      <div className={`look-device ${device}`}>
        <iframe key={device} ref={frame} title="Preview of the chat" src={url} sandbox="allow-scripts allow-same-origin" />
      </div>
      <p className="field-hint">Sample content. The preview sends nothing.</p>
    </section>
  );
}
