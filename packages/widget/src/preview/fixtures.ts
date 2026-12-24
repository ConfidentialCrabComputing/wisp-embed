import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import { textsIn } from "../shared/locale.js";
import type { PanelModel } from "../panel/panelModel.js";
import { firstViewOf } from "../panel/panelModel.js";
import { panelLocale, panelTexts } from "../panel/panelTexts.js";

export const previewStates = ["welcome", "conversation", "writing", "history", "limit", "unavailable", "storage", "verification", "card", "receipt", "phone"] as const;

export type PreviewState = (typeof previewStates)[number];

export function isPreviewState(value: unknown): value is PreviewState {
  return previewStates.some((state) => state === value);
}

export const samplePresentation = defaultPresentation("Wisp");

const samples = {
  en: {
    question: "Will this lens fit a Sony A7 IV?",
    answer: "Yes. This page lists a **Sony E mount**, the mount of the A7 IV. This is a sample reply.",
    page: "35 mm f/1.8 lens",
    titles: ["Lens for a Sony A7 IV", "Return policy"],
    card: { title: "Tell me when it is back", confirm: "Tell me", label: "Your e-mail or phone number", rows: ["Product", "Message"], message: "I need it before the 14th.\nThank you!" },
    call: "Call the shop now: **+33 1 99 00 27 14**. This is a sample reply.",
  },
  fr: {
    question: "Cet objectif va-t-il sur un Sony A7 IV ?",
    answer: "Oui. La fiche indique une **monture Sony E**, celle de l’A7 IV. Ceci est un exemple de réponse.",
    page: "Objectif 35 mm f/1.8",
    titles: ["Objectif pour un Sony A7 IV", "Politique de retour"],
    card: { title: "Me prévenir du retour en stock", confirm: "Me prévenir", label: "Votre e-mail ou téléphone", rows: ["Produit", "Message"], message: "Il me le faut avant le 14.\nMerci !" },
    call: "Appelez la boutique : **+33 1 99 00 27 14**. Ceci est un exemple de réponse.",
  },
};

const noMemory = { read: () => "", write: () => undefined };

export function fixtureModel(look: Presentation, state: PreviewState): PanelModel {
  const locale = panelLocale(look.locale);
  const presentation = { ...look, ...textsIn(locale, look, look.translations) };
  const texts = panelTexts(locale);
  const sample = samples[locale];
  const base: PanelModel = {
    place: presentation.format,
    presentation,
    locale,
    texts,
    view: firstViewOf(presentation.format),
    questions: presentation.starterQuestions,
    messages: [],
    pageMarks: {},
    reply: "",
    queued: "",
    isCut: false,
    isReplying: false,
    isOpening: false,
    isModal: false,
    requests: [],
    draft: "",
    sendable: false,
    isDraftGiven: false,
    pressing: undefined,
    history: { items: [], loaded: true, loading: false, failed: false, more: false },
    storageWarning: false,
    focusRequest: 0,
  };
  if (presentation.readPage) {
    base.page = { title: sample.page, on: true };
  }
  const asked: PanelModel = { ...base, view: "conversation", messages: [{ key: "question", role: "user", text: sample.question }] };
  const answered: PanelModel = { ...asked, messages: [...asked.messages, { key: "answer", role: "assistant", text: sample.answer }] };
  if (state === "conversation") {
    return answered;
  }
  const [product = "", message = ""] = sample.card.rows;
  const rows = [
    { label: product, value: sample.page },
    { label: message, value: sample.card.message },
  ];
  if (state === "card") {
    const card = { title: sample.card.title, confirm: sample.card.confirm, contact: { label: sample.card.label, required: true }, rows: rows.map((row, index) => ({ ...row, name: `row${index}`, editable: index > 0, long: index > 0 })) };
    return { ...answered, isReplying: true, requests: [{ requestID: 1, card, sending: false, contact: noMemory, confirm: () => undefined, decline: () => undefined }] };
  }
  if (state === "receipt") {
    const receipt = { conversationID: "sample", callID: "sample", title: sample.card.title, rows, contact: "z…@example.com" };
    return { ...answered, messages: [...answered.messages, { key: "receipt", role: "receipt", receipt }] };
  }
  if (state === "phone") {
    return { ...asked, messages: [...asked.messages, { key: "answer", role: "assistant", text: sample.call }] };
  }
  if (state === "writing") {
    return { ...asked, isReplying: true, reply: sample.answer.slice(0, 40) };
  }
  if (state === "history") {
    const items = sample.titles.map((title, index) => ({ conversationID: `sample-${index}`, title, createdAt: "2026-12-01T10:00:00Z", lastMessageAt: `2026-12-0${2 - index}T10:00:00Z` }));
    return { ...base, view: "history", history: { ...base.history, items } };
  }
  if (state === "limit") {
    return { ...answered, draft: sample.question, notice: { text: `${texts.limitShared} ${texts.retryAt.replace("{time}", "14:30")}`, action: "help", blocksSending: true } };
  }
  if (state === "unavailable") {
    return { ...base, notice: { text: texts.suspended, action: "check", blocksSending: true } };
  }
  if (state === "storage") {
    return { ...base, storageWarning: true };
  }
  if (state === "verification") {
    return { ...base, notice: { text: texts.attestation, action: "reload", blocksSending: true } };
  }
  return base;
}
