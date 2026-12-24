import { useState } from "react";
import { createRoot } from "react-dom/client";
import { publicInstallationSchema } from "@usewisp/embed-protocol/installation";
import type { PublicInstallation } from "@usewisp/embed-protocol/installation";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { applyAppearance, withOverrides } from "./appearance.js";
import { ConnectedPanel } from "./connectedPanel.js";
import { textsIn } from "../shared/locale.js";
import { connectHost, ownPageBridge } from "./hostBridge.js";
import type { HostBridge } from "./hostBridge.js";
import type { PanelPlace } from "./panelModel.js";
import { isPanelFormat } from "../shared/messages.js";
import { panelLocale, panelTexts } from "./panelTexts.js";
import type { PanelLocale } from "./panelTexts.js";
import "./fonts.css";
import "./panel.css";
import "./requestCard.css";
import "./toolView.css";

const root = createRoot(document.getElementById("root") as HTMLElement);

function verification(): "off" | undefined {
  if (__LOCAL_BUILD__) {
    return "off";
  }
  return undefined;
}

function Panel({ installation, bridge, place, locale }: { installation: PublicInstallation; bridge: HostBridge; place: PanelPlace; locale: PanelLocale }) {
  const [storageWarning, setStorageWarning] = useState(false);
  return (
    <ConversationProvider serviceURL={__SERVICE_URL__} assistantID={installation.assistantID} browserKeyScope={installation.installationID} verification={verification()} onBrowserKeyStorageUnavailable={() => setStorageWarning(true)}>
      <ConnectedPanel installation={installation} bridge={bridge} place={place} locale={locale} texts={panelTexts(locale)} storageWarning={storageWarning} />
    </ConversationProvider>
  );
}

async function start(): Promise<void> {
  const installation = publicInstallationSchema.parse(JSON.parse(document.getElementById("installation")?.textContent ?? "null"));
  if (installation.panelOrigin !== location.origin) {
    throw new Error("This panel belongs to another origin");
  }
  let place: PanelPlace = "page";
  let bridge = ownPageBridge();
  if (document.documentElement.dataset.own === undefined) {
    bridge = await connectHost(installation.siteOrigin);
    place = "bubble";
    if (isPanelFormat(bridge.overrides.format)) {
      place = bridge.overrides.format;
    }
  } else if (window.top !== window) {
    throw new Error("The page of an assistant is never framed");
  }
  document.documentElement.dataset.place = place;
  let chosen = installation.presentation.locale;
  if (bridge.overrides.locale === "en" || bridge.overrides.locale === "fr") {
    chosen = bridge.overrides.locale;
  }
  const locale = panelLocale(chosen);
  document.documentElement.lang = locale;
  const look = withOverrides(installation.presentation, bridge.overrides);
  const presentation = { ...look, ...textsIn(locale, look, look.translations) };
  applyAppearance(presentation);
  root.render(<Panel installation={{ ...installation, presentation }} bridge={bridge} place={place} locale={locale} />);
}

start().catch(() => {
  root.render(<p className="blocked">{panelTexts(panelLocale("auto")).blocked}</p>);
});
