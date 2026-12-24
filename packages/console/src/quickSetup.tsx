import { packOf } from "@wisp-embed/connector/packs";
import { maxEnrollmentNameLength } from "@usewisp/embed-protocol/enrollment";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { SiteHeader } from "./siteHeader.js";
import type { ConnectRequest } from "./connectRequest.js";
import { openAddress } from "./connectRequest.js";
import { conversationsIn } from "./connectSteps.js";
import { firstParts } from "./connectScreen.js";
import { ConnectSummary } from "./connectSummary.js";
import { Field } from "./formField.js";
import { formatCount } from "./formatting.js";
import { passkeysSupported } from "./passkeyBrowser.js";
import { startOrganization } from "./selfService.js";
import type { Attempt, Started, StartSettings } from "./selfService.js";
import { SetupProgress } from "./setupProgress.js";
import type { SetupPart } from "./setupProgress.js";
import "./connect.css";

export interface QuickSetupProps extends Omit<StartSettings, "name"> {
  monthlyTokenLimit: number;
  connecting: ConnectRequest | undefined;
  fixedName?: string;
  onStart: () => void;
  onStarted: (started: Started) => void;
  onKeyFiles: () => void;
  leave?: (address: string) => void;
}

const nameKey = "wispCompanyName";

function partOf(attempt: Attempt): SetupPart {
  if (!attempt.organizationID) {
    return "space";
  }
  if (!attempt.hasPasskey) {
    return "device";
  }
  return "assistants";
}

/*
 * The first time, on one page with one button. For a person who comes from
 * a shop, the page says what the shop gets, and the setup of the shop goes
 * on by itself afterwards. onKeyFiles leads to the way with two key files,
 * for those who want to hold them and for a browser without passkeys.
 */
export function QuickSetup({ monthlyTokenLimit, connecting, fixedName, onStart, onStarted, onKeyFiles, leave = openAddress, ...settings }: QuickSetupProps) {
  const [name, setName] = useState((fixedName ?? sessionStorage.getItem(nameKey) ?? connecting?.siteName ?? "").slice(0, maxEnrollmentNameLength));
  const [attempt, setAttempt] = useState<Attempt>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const running = useRef(false);
  const pack = connecting && packOf(connecting.pack);
  const conversations = formatCount(conversationsIn(monthlyTokenLimit));

  async function start(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (running.current) {
      return;
    }
    if (name.trim() === "") {
      setProblem("Write the name of your company or of your shop.");
      return;
    }
    running.current = true;
    onStart();
    setBusy(true);
    setProblem(undefined);
    try {
      const started = await startOrganization({ ...settings, name: name.trim() }, attempt, setAttempt);
      sessionStorage.removeItem(nameKey);
      onStarted(started);
    } catch (error) {
      let text = "Wisp could not finish. Press again: it goes on from where it stopped.";
      if (error instanceof Error && error.message) {
        text = error.message;
      }
      setProblem(text);
      setBusy(false);
    } finally {
      running.current = false;
    }
  }

  if (!passkeysSupported()) {
    return (
      <section className="single-screen connect-screen" aria-label="Set up">
        {connecting && <SiteHeader title={`Set up ${connecting.siteName}`} request={connecting} leave={leave} />}
        <p className="message">This browser cannot use your fingerprint, your face or the code of your device. Open this page in another browser, or use two key files instead.</p>
        <div className="install-actions">
          <button type="button" className="cta-button" onClick={onKeyFiles}>
            Use key files
          </button>
        </div>
      </section>
    );
  }
  let label = "Start";
  let title = "Start with Wisp";
  let parts: SetupPart[] = ["space", "device"];
  if (connecting) {
    label = "Set up my shop";
    title = `Set up ${connecting.siteName}`;
    parts = firstParts;
  }
  if (problem) {
    label = "Try again";
  }
  return (
    <section className="single-screen connect-screen" aria-label={title}>
      {connecting && <SiteHeader title={title} request={connecting} leave={leave} />}
      {!connecting && <h1>{title}</h1>}
      {pack && <ConnectSummary pack={pack} limits={{ tokensPerDay: monthlyTokenLimit, tokensPerMonth: monthlyTokenLimit }} />}
      <form className="quick-setup" aria-label="Set up" onSubmit={(event) => void start(event)}>
        {fixedName === undefined && !busy && (
          <Field label="The name of your company" error={undefined}>
            <input autoComplete="organization" maxLength={maxEnrollmentNameLength} value={name} onChange={(event) => {
                sessionStorage.setItem(nameKey, event.target.value);
                setName(event.target.value);
              }} />
          </Field>
        )}
        {busy && <SetupProgress parts={parts} current={partOf(attempt)} />}
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        {!busy && (
          <>
            <button type="submit" className="cta-button">
              {label}
            </button>
            <p className="helper-text">
              Your device then asks for your fingerprint, your face or its code. That is your key to Wisp: it stays on your device. You start with about {conversations} conversations a month, and can ask for more later.
            </p>
            {connecting && <p className="helper-text">Your visitors see nothing until you say so.</p>}
            <p className="helper-text">
              <button type="button" className="text-button" onClick={onKeyFiles}>
                I would rather hold my own key files
              </button>
            </p>
          </>
        )}
      </form>
    </section>
  );
}
