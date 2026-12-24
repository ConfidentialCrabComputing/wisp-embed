import { keyTakeoverMessage, keyTakeoverPath } from "@usewisp/embed-protocol/selfService";
import { toB64u, utf8 } from "@usewisp/embed-protocol/channelBytes";
import { passkeyUserID } from "@usewisp/embed-protocol/passkeys";
import { useState } from "react";
import { conversationsIn } from "./connectSteps.js";
import { generateEnrollmentKey } from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { formatCount, formatDay } from "./formatting.js";
import { SaveKeys, useGeneration } from "./keySaving.js";
import type { ManagementAPI, WispOrganization } from "./managementAPI.js";
import { Modal } from "./modal.js";
import { outcomeText } from "./outcomeText.js";
import { passkeySigner } from "./passkeyBrowser.js";
import { RefreshButton } from "./refresh.js";
import { SettingRow } from "./settingRow.js";
import { signedFailureMessage } from "./signedMessages.js";
import { operationalFields, passkeyNotUsed, readNoContent, send } from "./signedRequests.js";
import type { SignedConnection, SignedOutcome } from "./signedRequests.js";

interface OwnKeys {
  enrollment: GeneratedKey;
  recovery: GeneratedKey;
}

async function takeKeys(connection: SignedConnection, organizationID: string, { enrollment, recovery }: OwnKeys): Promise<SignedOutcome<void>> {
  const keys = { enrollmentPublicKey: enrollment.publicKey, recoveryPublicKey: recovery.publicKey };
  const fields = await operationalFields({ connection, signer: passkeySigner(), organizationID }, (signedID, requestID, timestamp) => keyTakeoverMessage(signedID, requestID, timestamp, keys));
  if (!fields) {
    return passkeyNotUsed;
  }
  return readNoContent(await send(connection, keyTakeoverPath, { ...fields, ...keys }));
}

const noPasskeyHere = "This device does not have the key of this company, or you closed the question. Nothing changed. Try again, or open the Console on the device that you used the first time.";

/** Makes the two key files, and asks the service for them only once both are saved. */
function TakeKeys({ connection, organizationID, onTaken, onClose }: { connection: SignedConnection; organizationID: string; onTaken: () => void; onClose: () => void }) {
  const { current, generate, saved, setSaved, generating } = useGeneration<OwnKeys>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function make(): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const proof = await passkeySigner().assert(utf8(organizationID));
    setBusy(false);
    const owner = toB64u(passkeyUserID(organizationID));
    if (!proof || (proof.userHandle ?? owner) !== owner) {
      setFailure(noPasskeyHere);
      return;
    }
    await generate(async () => ({ enrollment: await generateEnrollmentKey(), recovery: await generateEnrollmentKey() }));
  }

  async function take(keys: OwnKeys): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await takeKeys(connection, organizationID, keys);
    setBusy(false);
    if (outcome.kind === "ok") {
      onTaken();
      return;
    }
    if (outcome === passkeyNotUsed) {
      setFailure(noPasskeyHere);
      return;
    }
    setFailure(signedFailureMessage(outcome));
  }

  return (
    <Modal title="Take your own keys" busy={busy} onClose={onClose}>
      <p className="helper-text">Two files then prove that this company is yours. Your device keeps opening the Console and confirming everyday changes. Without the files, nobody can give you a copy, and Wisp cannot either.</p>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {!current && (
        <div className="actions">
          <button type="button" className="cta-button" disabled={generating || busy} onClick={() => void make()}>
            {(busy && "Confirm on your device…") || "Make my two key files"}
          </button>
        </div>
      )}
      {current && (
        <>
          <SaveKeys
            generationID={current.generationID}
            files={[
              { fileName: "enrollment-key.pem", pem: current.value.enrollment.pem },
              { fileName: "recovery-key.pem", pem: current.value.recovery.pem },
            ]}
            confirmation="I saved both files"
            saved={saved}
            onSavedChange={setSaved}
          />
          <div className="actions">
            <button type="button" className="cta-button" disabled={!saved || busy} onClick={() => void take(current.value)}>
              {(busy && "Confirm on your device…") || "Use these keys from now on"}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

type LimitAPI = Pick<ManagementAPI, "requestHigherLimit">;

/** The limit that an Organization which started by itself has until Wisp raises it. */
export function LimitRow({ api, organization, onChanged }: { api: LimitAPI; organization: WispOrganization; onChanged: () => void }) {
  const [problem, setProblem] = useState<string>();
  const { limitRequestedAt, monthlyTokenLimit } = organization;

  async function ask(): Promise<void> {
    setProblem(undefined);
    const outcome = await api.requestHigherLimit();
    if (outcome.kind !== "ok") {
      setProblem(outcomeText(outcome));
      return;
    }
    onChanged();
  }

  if (!organization.selfService) {
    return null;
  }
  let text = `About ${formatCount(conversationsIn(monthlyTokenLimit))} conversations for the whole company. Wisp raises it by hand after a short check.`;
  let label: string | undefined = "Ask for more";
  let value = "";
  if (limitRequestedAt) {
    text = `About ${formatCount(conversationsIn(monthlyTokenLimit))} conversations for the whole company. You asked for more on ${formatDay(limitRequestedAt)}: Wisp looks at it and writes to you.`;
    label = undefined;
    value = "Asked";
  }
  return <SettingRow title="Monthly limit" description={problem ?? text} value={value} action={label} onAction={() => void ask()} />;
}

/*
 * The page Enrollment key of an Organization that started by itself: its
 * passkey is its key, until it takes its own files. Without a copy of the
 * passkey elsewhere, the page says what losing the device would mean.
 */
export function PasskeyOwned({ api, connection, organization, isOnOneDevice, onChanged, onTaken }: { api: LimitAPI; connection: SignedConnection; organization: WispOrganization; isOnOneDevice: boolean; onChanged: () => void; onTaken: () => void }) {
  const [taking, setTaking] = useState(false);
  return (
    <section className="single-screen" aria-label="Your key">
      <div className="screen-heading">
        <h1>Your key</h1>
        <RefreshButton />
      </div>
      <p className="helper-text">Your fingerprint, your face or the code of your device proves that {organization.name} is yours. It confirms each new shop, person and API key.</p>
      {isOnOneDevice && (
        <aside className="state-banner" data-tone="info" aria-label="One device only">
          <div>
            <h2>Your key is on one device only</h2>
            <p>If you lose it, your sites go on working, but you can no longer connect a new one or let someone in. Take your own keys to be safe.</p>
          </div>
        </aside>
      )}
      <div className="setting-rows">
        <SettingRow title="Your own key files" description="For a clinic, a law firm or anybody whose auditor asks: you hold two files, and Wisp has no copy." value="Not taken" action="Take them" onAction={() => setTaking(true)} />
        <LimitRow api={api} organization={organization} onChanged={onChanged} />
      </div>
      {taking && (
        <TakeKeys
          connection={connection}
          organizationID={organization.organizationID}
          onClose={() => setTaking(false)}
          onTaken={() => {
            setTaking(false);
            onTaken();
            onChanged();
          }}
        />
      )}
    </section>
  );
}
