import type { MadeBy } from "@usewisp/embed-protocol/houseStyle";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import type { FormatName } from "@usewisp/embed-protocol/themes";
import type { ConversationPage } from "@usewisp/embed-protocol/conversation";
import type { PanelNotice } from "./notices.js";
import type { ToolViewButton } from "../shared/toolView.js";
import type { Receipt } from "./receipts.js";
import type { KeptView } from "./views.js";
import type { PendingCard } from "./siteTools.js";
import type { PanelLocale, PanelTexts } from "./panelTexts.js";

export type Summary = ConversationPage["conversations"][number];

interface Placed {
  key: string;
  at?: string;
}

export type ShownMessage = (Placed & { role: "user" | "assistant"; text: string; ending?: "stopped" | "interrupted" }) | (Placed & { role: "receipt"; receipt: Receipt }) | (Placed & { role: "view"; kept: KeptView; isLast: boolean });

export interface HistoryModel {
  items: Summary[];
  loaded: boolean;
  loading: boolean;
  failed: boolean;
  more: boolean;
  problem?: string;
}

/** Where the panel shows: in one of the formats of the script, or alone on its own page. */
export type PanelPlace = FormatName | "page";

export interface PanelModel {
  place: PanelPlace;
  siteOrigin?: string;
  presentation: Presentation;
  madeBy?: MadeBy | null;
  locale: PanelLocale;
  texts: PanelTexts;
  view: "home" | "conversation" | "history";
  questions: string[];
  messages: ShownMessage[];
  /** The page that the End User came to after a message, by the key of that message. */
  pageMarks: Record<string, string>;
  reply: string;
  /** What the End User wrote during an answer. It leaves when the answer ends. */
  queued: string;
  isReplying: boolean;
  isOpening: boolean;
  /** The last question got no whole answer, for example because the page was loaded again. */
  isCut: boolean;
  /** The panel covers the page: a sheet or the palette, which keeps the focus. */
  isModal: boolean;
  requests: PendingCard[];
  /** The button of a view whose tool is running. */
  pressing: ToolViewButton | undefined;
  draft: string;
  sendable: boolean;
  /** The page of the site wrote the draft, so the field says that nothing left yet. */
  isDraftGiven: boolean;
  history: HistoryModel;
  notice?: PanelNotice;
  storageWarning: boolean;
  page?: { title: string; on: boolean };
  focusRequest: number;
}

/** The first screen of a place: the formats that open from a field go straight to it. */
export function firstViewOf(place: PanelPlace): "home" | "conversation" {
  if (place === "bar" || place === "block" || place === "search") {
    return "conversation";
  }
  return "home";
}

export interface PanelActions {
  close: () => void;
  show: (view: PanelModel["view"]) => void;
  startNew: () => void;
  open: (conversationID: string) => void;
  remove: (conversationID: string) => Promise<void>;
  loadHistory: () => void;
  loadMore: () => void;
  setDraft: (text: string) => void;
  /** Sends a question that the End User chose, once the Assistant is ready. */
  ask: (question: string) => void;
  press: (kept: KeptView, button: ToolViewButton, onItem: boolean) => void;
  send: () => void;
  stop: () => void;
  togglePage: () => void;
  reload: () => void;
  check: () => void;
  /** With tall, the frame takes the height of a Conversation, or this one when it is more. */
  resize: (size: { height: number; tall: boolean }) => void;
}
