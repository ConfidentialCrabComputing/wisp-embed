import type { Clip } from "../src/dataset.js";
import type { Language } from "../src/normalization.js";

type Container = Clip["container"];

export interface PhraseSpec {
  clipID: string;
  language: Language;
  voice: string;
  voiceID: string;
  text: string;
  reference: string;
  containers: Container[];
  tags: string[];
}

export const voices = {
  sarah: "EXAVITQu4vr4xnSDxMaL",
  george: "JBFqnCBsd6RMkjVDRZzb",
  charlie: "IKne3meq5aSn9XLyUdCD",
  alice: "Xb7hH8MSUJpSbSDYk0k2",
  eric: "cjVigY5qzO86Huf0OWal",
  lily: "pFZP5JQG7iQjIQuC4Bku",
  brian: "nPczCjzI2devNBz1zQrb",
  laura: "FGY2WhTYpPnrIDTdsKH5",
  will: "bIHbv24MWmeRgasZH58o",
};

export type Voice = keyof typeof voices;

function phrases(language: Language, pool: Voice[], texts: [string, string[], string?][]): PhraseSpec[] {
  return texts.flatMap(([text, tags, reference], index) =>
    [0, 1].map((take) => {
      const voice = pool[(index * 2 + take) % pool.length] ?? "sarah";
      let container: Container = "webm";
      if ((index + take) % 2 === 1) {
        container = "mp4";
      }
      return { clipID: `${language}-${index + 1}-${voice}`, language, voice, voiceID: voices[voice], text, reference: reference ?? text, containers: [container], tags };
    }),
  );
}

const latencyText =
  "Please create a payment link for Northwind Bakery for 450 euros, send it to their billing address, and then show me every payment we received from Kestrel Logistics in October, including the refunds and the open invoices that are still waiting for a reminder.";

const otherVoices: Voice[] = ["laura", "brian", "lily", "will"];

export const phraseSpecs: PhraseSpec[] = [
  ...phrases("en", ["sarah", "george", "charlie", "alice"], [
    ["Create a payment link for Northwind Bakery for 450 euros.", ["entity", "amount"], "Create a payment link for Northwind Bakery for {450 euros|€450|450 €}."],
    ["How much did we refund last week?", ["question"]],
    ["Send invoice KS-2026-0419 to Kestrel Logistics.", ["entity", "code"]],
    ["Invite Léa Martin to the dashboard with the finance role.", ["entity", "accent"]],
    ["Create a coupon called WINTER20 with 20 percent off for 3 months.", ["code", "amount"], "Create a coupon called {WINTER20|winter 20} with {20 percent|20%} off for {3|three} months."],
    ["Show me the failed payments from yesterday.", ["question"]],
    ["Pause the subscription for Maple and Rye Café until next month.", ["entity", "accent"], "Pause the subscription for {Maple and Rye|Maple & Rye} Café until next month."],
    ["What is our available balance right now?", ["question"]],
    ["Refund the last payment from Blue Heron Studio.", ["entity"]],
    ["Export all invoices from October as a spreadsheet.", ["question"]],
  ]),
  ...phrases("ru", otherVoices, [
    ["Создай ссылку на оплату для Northwind Bakery на 450 евро.", ["entity", "amount"], "Создай ссылку на оплату для Northwind Bakery на {450 евро|€450|450 €}."],
    ["Сколько мы вернули клиентам на прошлой неделе?", ["question"]],
    ["Отмени подписку клиента Blue Heron Studio в конце периода.", ["entity"]],
    ["Какая выручка была в октябре?", ["question"]],
    ["Верни 100 евро по платежу номер 204.", ["amount"], "Верни {100 евро|€100|100 €} по платежу номер 204."],
    ["Покажи все неудачные платежи за вчера.", ["question"]],
    ["Пригласи Анну Иванову с ролью бухгалтера.", ["entity"]],
    ["Какой у нас сейчас доступный баланс?", ["question"]],
    ["Отправь счёт клиенту Kestrel Logistics.", ["entity"], "Отправь {счёт|счет} клиенту Kestrel Logistics."],
    ["Создай купон на 10 процентов для новых клиентов.", ["amount"], "Создай купон на {10 процентов|10%|десять процентов} для новых клиентов."],
  ]),
  ...phrases("de", otherVoices, [
    ["Erstelle einen Zahlungslink über 450 Euro für Northwind Bakery.", ["entity", "amount"], "Erstelle einen Zahlungslink über {450 Euro|€450|450 €} für Northwind Bakery."],
    ["Wie viel Guthaben habe ich gerade verfügbar?", ["question"]],
    ["Lade Paul Schneider mit der Rolle Support ein.", ["entity"]],
    ["Erstelle eine Rechnung über 780 Euro für Blue Heron Studio.", ["entity", "amount"], "Erstelle eine Rechnung über {780 Euro|€780|780 €} für Blue Heron Studio."],
    ["Welche Auszahlungen sind noch offen?", ["question"]],
    ["Zeig mir alle fehlgeschlagenen Zahlungen von gestern.", ["question"]],
    ["Pausiere das Abonnement von Kestrel Logistics.", ["entity"]],
    ["Erstatte die letzte Zahlung von Northwind Bakery.", ["entity"]],
    ["Wie hoch war unser Umsatz im Oktober?", ["question"]],
    ["Exportiere alle Rechnungen als Tabelle.", ["question"]],
  ]),
  ...phrases("fr", ["eric", "lily", "brian", "laura"], [
    ["Crée un lien de paiement de 450 euros pour Northwind Bakery.", ["entity", "amount"], "Crée un lien de paiement de {450 euros|€450|450 €} pour Northwind Bakery."],
    ["Quel a été notre chiffre d'affaires en octobre ?", ["question"]],
    ["Rembourse 100 euros du paiement de Kestrel Logistics.", ["entity", "amount"], "Rembourse {100 euros|€100|100 €} du paiement de Kestrel Logistics."],
    ["Mets en pause l'abonnement de Maple & Rye Café.", ["entity", "accent"], "Mets en pause l'abonnement de {Maple & Rye|Maple and Rye} Café."],
    ["Montre-moi les litiges ouverts.", ["question"]],
    ["Affiche les paiements échoués d'hier.", ["question"]],
    ["Invite Camille Dubois avec le rôle de comptable.", ["entity"]],
    ["Quel est notre solde disponible aujourd'hui ?", ["question"]],
    ["Envoie la facture à Blue Heron Studio.", ["entity"]],
    ["Crée un coupon de 10 % pour les nouveaux clients.", ["amount"], "Crée un coupon de {10 %|10 pour cent|dix pour cent} pour les nouveaux clients."],
  ]),
  ...phrases("es", otherVoices, [
    ["Crea un enlace de pago de 450 euros para Northwind Bakery.", ["entity", "amount"], "Crea un enlace de pago de {450 euros|€450|450 €} para Northwind Bakery."],
    ["¿Cuánto dinero tengo disponible ahora mismo?", ["question"]],
    ["Envía la factura a Kestrel Logistics hoy.", ["entity"]],
    ["Invita a Lucía García con el rol de finanzas.", ["entity", "accent"]],
    ["Crea un cupón del 15 por ciento durante 3 meses.", ["amount"], "Crea un cupón del {15 por ciento|15 %} durante {3|tres} meses."],
    ["Muéstrame los pagos fallidos de ayer.", ["question"]],
    ["Pausa la suscripción de Blue Heron Studio.", ["entity"]],
    ["¿Cuál fue nuestra facturación en octubre?", ["question"]],
    ["Reembolsa el último pago de Northwind Bakery.", ["entity"]],
    ["Exporta todas las facturas de octubre.", ["question"]],
  ]),
  ...phrases("ja", otherVoices, [
    ["ノースウィンド・ベーカリーに450ユーロの支払いリンクを作成してください。", ["entity", "amount"], "ノースウィンド・ベーカリーに{450|四百五十}ユーロの支払いリンクを作成してください。"],
    ["先週の返金額はいくらですか。", ["question"]],
    ["ケストレル・ロジスティクスに請求書を送ってください。", ["entity"]],
    ["10月の売上を教えてください。", ["question", "amount"], "{10月|十月}の売上を教えてください。"],
    ["サポート担当としてポールを招待してください。", ["entity"]],
    ["昨日失敗した支払いを表示してください。", ["question"]],
    ["ブルー・ヘロン・スタジオのサブスクリプションを一時停止してください。", ["entity"]],
    ["現在の利用可能残高を教えてください。", ["question"]],
    ["ノースウィンド・ベーカリーの最後の支払いを返金してください。", ["entity"]],
    ["新規顧客向けに10%オフのクーポンを作成してください。", ["amount"], "新規顧客向けに{10%|10パーセント|十パーセント}オフのクーポンを作成してください。"],
  ]),
  {
    clipID: "en-latency",
    language: "en",
    voice: "sarah",
    voiceID: voices.sarah,
    text: latencyText,
    reference: latencyText,
    containers: ["webm", "mp4"],
    tags: ["latency"],
  },
];

export interface GeneratedSpec {
  clipID: string;
  kind: "silence" | "noise" | "hum";
  containers: Container[];
  tags: string[];
}

export const generatedSpecs: GeneratedSpec[] = [
  { clipID: "silence", kind: "silence", containers: ["webm"], tags: ["silence", "hallucination"] },
  { clipID: "noise", kind: "noise", containers: ["mp4"], tags: ["noise", "hallucination"] },
  { clipID: "hum", kind: "hum", containers: ["webm"], tags: ["noise", "hallucination"] },
];
