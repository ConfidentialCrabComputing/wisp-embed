import { packOf } from "@wisp-embed/connector/packs";
import type { StarterPack } from "@wisp-embed/connector/pack";
import { useEffect, useRef, useState } from "react";
import { EarlierAssistants } from "./connectReview.js";
import { forgetSiteRequest, keepProgress, openAddress, readProgress, returnAddress, useSiteRequest } from "./connectRequest.js";
import type { ConnectRequest } from "./connectRequest.js";
import { finishSite, keyNameFor, prepareSite, publicLimits } from "./connectSteps.js";
import type { Choice, Made } from "./connectSteps.js";
import { ConnectSummary } from "./connectSummary.js";
import type { Route } from "./consoleRoutes.js";
import { readHouse } from "./houseLook.js";
import type { House } from "./houseLook.js";
import { KeyFileHelp } from "./keyFileHelp.js";
import type { ManagementAPI, WispOrganization } from "./managementAPI.js";
import { SetupProgress } from "./setupProgress.js";
import type { SetupPart } from "./setupProgress.js";
import { registerBackOfficeKey } from "./signedKeyRequests.js";
import { signedFailureMessage } from "./signedMessages.js";
import type { SignedConnection, SignedOutcome, Signing } from "./signedRequests.js";
import { SignerFields } from "./signerFields.js";
import { SiteHeader } from "./siteHeader.js";
import { findSite, valueOf } from "./siteInstallations.js";
import type { FoundSite } from "./siteInstallations.js";
import "./connect.css";

export interface ConnectScreenProps {
  api: ManagementAPI;
  connection: SignedConnection | undefined;
  navigate: (route: Route) => void;
  /** The key of an Organization that this page made a moment ago. The setup then goes on without another press. */
  owner?: Signing;
  leave?: (address: string) => void;
}

const parts: SetupPart[] = ["assistants", "content", "link"];
export const firstParts: SetupPart[] = ["space", "device", ...parts];

function partOf(made: Made): SetupPart {
  if (!made.staffAssistantID) {
    return "assistants";
  }
  if (made.files === undefined) {
    return "content";
  }
  return "link";
}

function refusalText(refused: SignedOutcome<unknown>, signing: Signing, isMade: boolean): string {
  if (refused.kind === "refused" && refused.error === "unauthenticated" && isMade) {
    return "This took too long to finish alone. Your two assistants are ready: confirm once more with your device.";
  }
  if (refused.kind === "refused" && refused.error === "unauthenticated" && signing.signer.kind === "key") {
    return "This key file does not open your Organization. Choose enrollment-key.pem, not the recovery file, and the one of this Organization.";
  }
  if (refused.kind === "refused" && refused.error === "passkeyNotUsed") {
    return "Your device did not confirm. Your two assistants are ready: press again, then use your fingerprint, your face or the code of the device. If this device never opened Wisp for your company, use the one that did.";
  }
  return signedFailureMessage(refused);
}

/** A key that was registered although its answer was lost is found again by its public half. */
async function approvedKeyID(api: ManagementAPI, signing: Signing, request: ConnectRequest, assistantID: string, isMade: boolean): Promise<string> {
  const key = { assistantID, name: keyNameFor(request), publicKey: request.publicKey };
  const registered = await registerBackOfficeKey(signing, key);
  if (registered.kind === "ok") {
    return registered.value.keyID;
  }
  const listed = await api.listBackOfficeKeys();
  if (listed.kind === "ok") {
    const known = listed.value.find((entry) => entry.publicKey === key.publicKey && entry.assistantID === assistantID);
    if (known) {
      return known.keyID;
    }
  }
  throw new Error(refusalText(registered, signing, isMade));
}

function NothingToConnect({ navigate }: { navigate: (route: Route) => void }) {
  return (
    <section className="single-screen connect-screen" aria-label="Connect a site">
      <h2>Connect a site</h2>
      <p className="helper-text">Start from your shop: install the Wisp extension in its back office, then press Connect to Wisp. This page opens with what it asks for.</p>
      <button type="button" className="secondary-button" onClick={() => navigate({ view: "install" })}>
        Install with a script instead
      </button>
    </section>
  );
}

/** The page between the two halves of a first setup, while the Console opens the new Organization. It looks like both, so nothing moves. */
export function SettingUpShop({ request, monthlyTokenLimit, leave = openAddress }: { request: ConnectRequest; monthlyTokenLimit: number | undefined; leave?: (address: string) => void }) {
  const pack = packOf(request.pack);
  return (
    <section className="single-screen connect-screen" aria-label="Set up your shop">
      <SiteHeader title={`Set up ${request.siteName}`} request={request} leave={leave} />
      {pack && <ConnectSummary pack={pack} limits={{ tokensPerDay: monthlyTokenLimit, tokensPerMonth: monthlyTokenLimit }} />}
      <div className="quick-setup">
        <SetupProgress parts={firstParts} current="assistants" />
      </div>
    </section>
  );
}

function limitsOf(found: FoundSite | undefined, isKept: boolean, organization: WispOrganization | undefined, house: House | undefined) {
  if (isKept && found?.kept) {
    return found.kept.open.document.limits;
  }
  const most = organization?.monthlyTokenLimit ?? Infinity;
  const tokensPerMonth = Math.min(house?.style.siteTokensPerMonth ?? publicLimits.tokensPerMonth, most);
  return { tokensPerMonth, tokensPerDay: Math.min(publicLimits.tokensPerDay, tokensPerMonth) };
}

/*
 * Sets up the site whose extension opened the Console, on one page with one
 * button: both Assistants, the public pages, the look, and the key of the
 * back office, which a passkey, a key file or the key of a just made
 * Organization approves. A failure keeps what is done, and the same button
 * goes on from there. Only identifiers go back to the shop, which first
 * shows the Assistant to its own people.
 */
function ConnectSteps({ request, pack, expiresAt, api, connection, navigate, owner, leave }: ConnectScreenProps & { request: ConnectRequest; pack: StarterPack; expiresAt: number; leave: (address: string) => void }) {
  const [made, setMade] = useState<Made>(() => readProgress(request));
  const [found, setFound] = useState<FoundSite>();
  const [house, setHouse] = useState<House>();
  const [organization, setOrganization] = useState<WispOrganization>();
  const [choice, setChoice] = useState<Choice>(made.choice ?? "keep");
  const [signing, setSigning] = useState<Signing | undefined>(owner);
  const [isOwner, setIsOwner] = useState(owner !== undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [expired, setExpired] = useState(() => Date.now() > expiresAt);
  const hasStartedAlone = useRef(false);
  const work = async (run: () => Promise<void>) => {
    if (Date.now() > expiresAt) {
      setExpired(true);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      let text = "Wisp could not finish. Try again: it goes on from where it stopped.";
      if (error instanceof Error && error.message) {
        text = error.message;
      }
      setProblem(text);
      setBusy(false);
    }
  };
  const look = () =>
    work(async () => {
      const [site, style, read] = await Promise.all([findSite(api, pack, request), readHouse(api), api.readOrganization()]);
      setHouse(style);
      if (read.kind === "ok") {
        setOrganization(read.value);
      }
      setFound(site);
      setBusy(false);
    });
  useEffect(() => void look(), [api]);

  const isKept = found?.kept !== undefined && choice === "keep";
  const setUp = (signer: Signing) =>
    work(async () => {
      let progress = made;
      const remember = (next: Made) => {
        progress = next;
        setMade(next);
        keepProgress(request, next);
      };
      let [kept, chosen]: [FoundSite["kept"], Choice] = [undefined, "new"];
      if (isKept) {
        [kept, chosen] = [found.kept, "keep"];
      }
      const models = valueOf(await api.listModels());
      const model = models.find((entry) => entry.default) ?? models[0];
      await prepareSite({ api, pack, request, model: model?.modelID ?? "", kept, house }, { ...progress, choice: chosen }, remember);
      const { staffAssistantID = "", installationID = "", publicAssistantID = "" } = progress;
      const keyID = progress.keyID ?? (await approvedKeyID(api, signer, request, staffAssistantID, signer === owner).catch((error: unknown) => {
        setIsOwner(false);
        throw error;
      }));
      remember({ ...progress, keyID });
      const connected = { installationID, staffAssistantID, keyID };
      await finishSite(api, request, progress, connected);
      forgetSiteRequest();
      leave(returnAddress(request, { ...connected, publicAssistantID }));
    });
  useEffect(() => {
    if (owner && found && !hasStartedAlone.current) {
      hasStartedAlone.current = true;
      void setUp(owner);
    }
  }, [owner, found]);

  if (expired) {
    return (
      <section className="single-screen connect-screen" aria-label="Set up your shop">
        <SiteHeader title={`Set up ${request.siteName}`} request={request} leave={leave} />
        <div className="message" role="alert">
          <p>
            <strong>Your shop waited one hour, and its request has ended.</strong> Go back to your shop and press Connect to Wisp again. What you already did here is kept.
          </p>
        </div>
        <div className="install-actions">
          <button
            type="button"
            className="cta-button"
            onClick={() => {
              forgetSiteRequest();
              leave(request.returnURL);
            }}
          >
            Go back to my shop
          </button>
        </div>
      </section>
    );
  }
  let shownParts = parts;
  if (isOwner) {
    shownParts = firstParts;
  }
  const started = made.before !== undefined;
  const isSettingUp = (busy && found !== undefined) || (isOwner && !problem);
  let label = "Set up my shop";
  if (isKept) {
    label = "Update my two assistants";
  }
  if (problem) {
    label = "Try again";
  }
  let sentence = "Your visitors see nothing until you say so.";
  if (request.shown) {
    sentence = "Your visitors keep the assistant they have meanwhile.";
  }
  return (
    <section className="single-screen connect-screen" aria-label="Set up your shop">
      <SiteHeader title={`Set up ${request.siteName}`} request={request} leave={leave} />
      <ConnectSummary pack={pack} limits={limitsOf(found, isKept, organization, house)} />
      {found && !started && !isSettingUp && <EarlierAssistants found={found} pack={pack} request={request} choice={choice} onChoice={setChoice} />}
      <div className="quick-setup">
        {isSettingUp && <SetupProgress parts={shownParts} current={partOf(made)} />}
        {!isSettingUp && !isOwner && connection && (
          <div>
            <SignerFields connection={connection} keyLabel="Your key file, enrollment-key.pem" passkey="offered" plain onSigning={setSigning} />
            {signing?.signer.kind !== "passkey" && <KeyFileHelp onReplaceKey={() => navigate({ view: "enrollmentKey" })} />}
          </div>
        )}
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        {!isSettingUp && (
          <>
            <button
              type="button"
              className="cta-button"
              disabled={busy || (found !== undefined && !signing)}
              onClick={() => {
                if (found && signing) {
                  void setUp(signing);
                  return;
                }
                void look();
              }}
            >
              {label}
            </button>
            <p className="helper-text">{sentence}</p>
            {organization && (
              <p className="helper-text">
                It will belong to {organization.name}, your company at Wisp.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function ConnectScreen({ leave = openAddress, ...props }: ConnectScreenProps) {
  const asked = useSiteRequest();
  const pack = asked?.kind === "connect" && packOf(asked.request.pack);
  if (asked?.kind !== "connect" || !pack) {
    return <NothingToConnect navigate={props.navigate} />;
  }
  return <ConnectSteps {...props} leave={leave} request={asked.request} pack={pack} expiresAt={asked.expiresAt} />;
}
