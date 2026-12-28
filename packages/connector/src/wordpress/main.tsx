import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { tabMemory } from "@wisp-embed/widget/tabMemory";
import { staffToolsOf } from "../pack.js";
import type { StarterPack } from "../pack.js";
import { prestaShopPack } from "../packs/prestashop.js";
import { wooCommercePack } from "../packs/woocommerce.js";
import { wordPressPack } from "../packs/wordpress.js";
import { createConnectorAPI } from "../staff/connectorAPI.js";
import styles from "../staff/staff.css?inline";
import { StaffPanel } from "../staff/staffPanel.js";
import { tradeStaffPass } from "../staff/staffSession.js";
import { staffTexts } from "../staff/staffTexts.js";
import drawer from "./drawer.css?inline";
import { chosenRows, hasUnsavedEdits, refreshFields, watchEdits } from "./pageEdits.js";

interface Settings {
  pack: string;
  base: string;
  nonce: string;
  serviceURL: string;
  assistantID: string;
  locale: "en" | "fr";
  showsProducts: boolean;
  /** The address of each screen that this person may open. The one of a product or an order ends where its ID goes. */
  screens: Record<string, string>;
  screen: string;
}

declare global {
  interface Window {
    wispStaff?: Settings;
  }
}

const openKey = "wispStaffOpen";
const besidePage = "(min-width: 1100px)";

/** The back office says which one it is: this script is the same in WordPress and in PrestaShop. */
const pack: StarterPack = [wordPressPack, prestaShopPack].find((entry) => entry.key === window.wispStaff?.pack) ?? wooCommercePack;
const { staff } = pack;

/** The parameter that gives the ID of the screens that show one thing. */
const shownBy: Record<string, string> = { product: "productID", order: "orderID", page: "pageID" };

function screenOpener({ screens }: Settings, args: Record<string, unknown>): () => void {
  const screen = String(args.screen);
  const address = screens[screen];
  if (address === undefined) {
    throw new Error("The role of this person has no such screen.");
  }
  const needed = shownBy[screen];
  if (needed === undefined) {
    return () => window.location.assign(address);
  }
  const shownID = String(args[needed] ?? "");
  if (!/^\d+$/.test(shownID)) {
    throw new Error(`Give ${needed}, read with a tool.`);
  }
  return () => window.location.assign(address + shownID);
}

function Drawer({ settings }: { settings: Settings }) {
  const [pressed, setPressed] = useState(false);
  const [open, setOpen] = useState(() => tabMemory.read(openKey) !== undefined && window.matchMedia(besidePage).matches);
  const [gone, setGone] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const texts = staffTexts(settings.locale);
  const show = useCallback((next: boolean) => {
    setOpen(next);
    let kept: string | undefined;
    if (next) {
      kept = "1";
    }
    tabMemory.write(openKey, kept);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("wispStaffOpen", open);
  }, [open]);
  const refresh = useCallback(() => {
    if (!settings.showsProducts) {
      return;
    }
    if (hasUnsavedEdits()) {
      void refreshFields().then(() => setOutdated(true), () => setOutdated(true));
      return;
    }
    window.location.reload();
  }, []);
  if (!open) {
    return (
      <button type="button" className="launch" title={texts.open} onClick={() => {
          setPressed(true);
          show(true);
        }}>
        {staff.name}
      </button>
    );
  }
  return (
    <aside className="drawer" aria-label={staff.name}>
      {outdated && (
        <p className="outdated" role="alert">
          {texts.outdated}{" "}
          <button type="button" className="plain" onClick={() => setOutdated(false)}>
            {texts.understood}
          </button>
        </p>
      )}
      {gone && (
        <div className="gone">
          <p>{texts.gone}</p>
          <button type="button" className="second" onClick={() => window.location.reload()}>
            {texts.reload}
          </button>
        </div>
      )}
      {!gone && <StaffPanel
        connection={{ base: settings.base, headers: { "x-wp-nonce": settings.nonce }, onGone: () => setGone(true) }}
        service={{ serviceURL: settings.serviceURL, assistantID: settings.assistantID, verification: __VERIFICATION__ }}
        name={staff.name}
        welcome={staff.welcome}
        questions={staff.questions}
        tools={staffToolsOf(pack).map(({ name, level }) => ({ name, level }))}
        locale={settings.locale}
        onClose={() => show(false)}
        takesFocus={pressed}
        openScreen={(args) => screenOpener(settings, args)}
        hasEdits={hasUnsavedEdits}
        onChanged={() => undefined}
        onSaved={refresh}
        screen={() => settings.screen + chosenRows()}
      />}
    </aside>
  );
}

/** Tells the person on the Wisp page whether this back office can sign its staff in, by doing it once. */
function Check({ settings, line }: { settings: Settings; line: HTMLElement }) {
  useEffect(() => {
    const api = createConnectorAPI({ base: settings.base, headers: { "x-wp-nonce": settings.nonce } });
    const service = { serviceURL: settings.serviceURL, assistantID: settings.assistantID, verification: __VERIFICATION__ };
    api
      .session()
      .then((pass) => tradeStaffPass(service, pass))
      .then(
        () => {
          line.textContent = "Connected. The service accepted a sign-in from this back office just now.";
        },
        () => {
          line.textContent = "The service refused a sign-in from this back office. If its key was revoked in the Wisp Console, disconnect here, then connect again.";
        },
      );
  }, []);
  return null;
}

const settings = window.wispStaff;
if (settings) {
  const host = document.createElement("div");
  host.id = "wispStaff";
  document.body.append(host);
  watchEdits(host);
  const shadow = host.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`${styles}\n${drawer}`);
  shadow.adoptedStyleSheets = [sheet];
  const line = document.getElementById("wispCheck");
  createRoot(shadow).render(
    <>
      <Drawer settings={settings} />
      {line && <Check settings={settings} line={line} />}
    </>,
  );
}
