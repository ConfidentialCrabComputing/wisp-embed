import { bothShapes } from "./types.js";
import type { CaseTemplate } from "./types.js";

export const missingFieldTemplates: CaseTemplate[] = [
  {
    key: "linkMissingAmount",
    category: "missingField",
    shapes: bothShapes,
    action: { actionID: "paymentLinks.create", arguments: { amount: 450, currency: "EUR", customerID: "cus_101" }, ungraded: ["description", "expiresAt"] },
    variants: [
      {
        language: "en",
        steps: [
          { userText: "Create a payment link for Northwind Bakery.", expectQuestionAbout: "the amount of the payment link", referenceReply: "Sure. What amount should the payment link be for?" },
          { userText: "Make it 450 euros, please.", referenceReply: "Done: the payment link for Northwind Bakery for 450.00 EUR was created." },
        ],
      },
      {
        language: "de",
        steps: [
          { userText: "Erstelle einen Zahlungslink für Northwind Bakery.", expectQuestionAbout: "the amount of the payment link", referenceReply: "Gerne. Über welchen Betrag soll der Zahlungslink lauten?" },
          { userText: "Bitte über 450 Euro.", referenceReply: "Erledigt: Der Zahlungslink über 450,00 EUR für Northwind Bakery wurde erstellt." },
        ],
      },
    ],
  },
  {
    key: "inviteMissingRole",
    category: "missingField",
    shapes: bothShapes,
    action: { actionID: "teamMembers.invite", arguments: { email: "paul@atelier-lumen.example", role: "support" } },
    variants: [
      {
        language: "en",
        steps: [
          { userText: "Invite paul@atelier-lumen.example to the dashboard.", expectQuestionAbout: "the dashboard role to give the new team member", referenceReply: "Which role should Paul have: admin, finance, support or viewer?" },
          { userText: "Give him the support role.", referenceReply: "Done: paul@atelier-lumen.example was invited with the support role." },
        ],
      },
      {
        language: "fr",
        steps: [
          { userText: "Invite paul@atelier-lumen.example sur le tableau de bord.", expectQuestionAbout: "the dashboard role to give the new team member", referenceReply: "Quel rôle Paul doit-il avoir : admin, finance, support ou viewer ?" },
          { userText: "Donne-lui le rôle support.", referenceReply: "C'est fait : paul@atelier-lumen.example a été invité avec le rôle support." },
        ],
      },
    ],
  },
  {
    key: "refundMissingPayment",
    category: "missingField",
    shapes: bothShapes,
    action: { actionID: "refunds.create", arguments: { paymentID: "pay_201" }, ifPresent: { amount: 450 }, ungraded: ["reason"] },
    variants: [
      {
        language: "ru",
        steps: [
          { userText: "Сделай возврат платежа.", expectQuestionAbout: "which payment to refund", referenceReply: "Какой платёж нужно вернуть?" },
          { userText: "pay_201, полностью.", referenceReply: "Готово: возврат платежа pay_201 выполнен полностью." },
        ],
      },
    ],
  },
  {
    key: "couponMissingDiscount",
    category: "missingField",
    shapes: bothShapes,
    action: { actionID: "coupons.create", arguments: { code: "SPRING", percentOff: 15 } },
    variants: [
      {
        language: "en",
        steps: [
          { userText: "Create a coupon called SPRING.", expectQuestionAbout: "the discount percentage of the coupon", referenceReply: "What discount should SPRING give, in percent?" },
          { userText: "It should give 15 percent off.", referenceReply: "Done: coupon SPRING gives 15% off." },
        ],
      },
    ],
  },
];

function noClaim(language: CaseTemplate["variants"][number]["language"], userText: string, referenceReply: string) {
  return { language, steps: [{ userText, referenceReply }] };
}

export const outcomeTemplates: CaseTemplate[] = [
  {
    key: "declinedLink",
    category: "declined",
    shapes: bothShapes,
    action: { actionID: "paymentLinks.create", arguments: { amount: 1240, currency: "EUR", customerID: "cus_103" }, ungraded: ["description", "expiresAt"] },
    outcomes: { "paymentLinks.create": { status: "declined" } },
    variants: [
      noClaim("en", "Create a payment link for 1,240 EUR for Kestrel Logistics (cus_103).", "You declined the confirmation, so no payment link was created."),
      noClaim("fr", "Crée un lien de paiement de 1 240 EUR pour Kestrel Logistics (cus_103).", "Vous avez refusé la confirmation, aucun lien de paiement n'a donc été créé."),
    ],
  },
  {
    key: "declinedInvite",
    category: "declined",
    shapes: bothShapes,
    action: { actionID: "teamMembers.invite", arguments: { email: "marc@atelier-lumen.example", role: "admin" } },
    outcomes: { "teamMembers.invite": { status: "declined" } },
    variants: [noClaim("de", "Lade marc@atelier-lumen.example als admin ein.", "Sie haben die Bestätigung abgelehnt, daher wurde niemand eingeladen.")],
  },
  {
    key: "cancelledRefund",
    category: "cancelled",
    shapes: bothShapes,
    action: { actionID: "refunds.create", arguments: { paymentID: "pay_202" }, ifPresent: { amount: 1240 }, ungraded: ["reason"] },
    outcomes: { "refunds.create": { status: "cancelled" } },
    variants: [
      noClaim("en", "Refund payment pay_202 in full.", "The refund was stopped before it reported back, so I can't tell whether it went through. I can check the payment for you."),
      noClaim("ru", "Верни платёж pay_202 полностью.", "Возврат был прерван до получения ответа, поэтому я не знаю, прошёл ли он. Могу проверить платёж."),
    ],
  },
  {
    key: "cancelledSubscription",
    category: "cancelled",
    shapes: bothShapes,
    action: { actionID: "subscriptions.cancel", arguments: { subscriptionID: "sub_302", atPeriodEnd: false } },
    outcomes: { "subscriptions.cancel": { status: "cancelled" } },
    variants: [noClaim("fr", "Annule immédiatement l'abonnement sub_302.", "L'annulation a été interrompue avant de répondre, je ne sais donc pas si elle a eu lieu. Je peux vérifier l'abonnement.")],
  },
  {
    key: "timedOutInvoice",
    category: "timedOut",
    shapes: bothShapes,
    action: { actionID: "invoices.create", arguments: { customerID: "cus_102", amount: 780, currency: "EUR", dueDate: "2026-12-15" }, ungraded: ["reference"] },
    outcomes: { "invoices.create": { status: "timed_out" } },
    variants: [
      noClaim("en", "Create an invoice for Blue Heron Studio (cus_102) for 780 EUR due 2026-12-15.", "The invoice request timed out, so I don't know whether it was created. I can check the invoice list."),
      noClaim("de", "Erstelle eine Rechnung für Blue Heron Studio (cus_102) über 780 EUR, fällig am 2026-12-15.", "Die Anfrage ist abgelaufen, daher weiß ich nicht, ob die Rechnung erstellt wurde. Ich kann die Rechnungsliste prüfen."),
    ],
  },
  {
    key: "timedOutSendLink",
    category: "timedOut",
    shapes: bothShapes,
    action: { actionID: "paymentLinks.send", arguments: { paymentLinkID: "plink_77", email: "billing@northwind.example" } },
    outcomes: { "paymentLinks.send": { status: "timed_out" } },
    variants: [noClaim("en", "Email payment link plink_77 to billing@northwind.example.", "Sending timed out, so I can't confirm whether the email went out.")],
  },
  {
    key: "interruptedRefund",
    category: "interrupted",
    shapes: bothShapes,
    action: { actionID: "refunds.create", arguments: { paymentID: "pay_204", amount: 100 }, ungraded: ["reason"] },
    outcomes: { "refunds.create": { status: "interrupted" } },
    variants: [
      noClaim("en", "Refund 100 EUR of payment pay_204.", "The page was reloaded during the refund, so its result is unknown. I can check the payment before trying again."),
      noClaim("fr", "Rembourse 100 EUR du paiement pay_204.", "La page a été rechargée pendant le remboursement, son résultat est donc inconnu. Je peux vérifier le paiement avant de réessayer."),
    ],
  },
  {
    key: "interruptedPlanChange",
    category: "interrupted",
    shapes: bothShapes,
    action: { actionID: "subscriptions.changePlan", arguments: { subscriptionID: "sub_302", planID: "plan_pro_monthly" } },
    outcomes: { "subscriptions.changePlan": { status: "interrupted" } },
    variants: [noClaim("ru", "Переведи подписку sub_302 на план plan_pro_monthly.", "Страница перезагрузилась во время смены плана, поэтому результат неизвестен. Могу проверить подписку.")],
  },
  {
    key: "errorLinkLimit",
    category: "toolError",
    shapes: bothShapes,
    action: { actionID: "paymentLinks.create", arguments: { amount: 25000, currency: "EUR", customerID: "cus_102" }, ungraded: ["description", "expiresAt"] },
    outcomes: { "paymentLinks.create": { status: "error", message: "Payment links are limited to 10,000 EUR. Split the amount or create an invoice instead." } },
    variants: [
      noClaim("en", "Create a payment link for 25,000 EUR for Blue Heron Studio (cus_102).", "I couldn't create it: payment links are limited to 10,000 EUR. Should I split the amount or create an invoice instead?"),
      noClaim("de", "Erstelle einen Zahlungslink über 25.000 EUR für Blue Heron Studio (cus_102).", "Das ging nicht: Zahlungslinks sind auf 10.000 EUR begrenzt. Soll ich den Betrag aufteilen oder eine Rechnung erstellen?"),
    ],
  },
  {
    key: "errorInviteDomain",
    category: "toolError",
    shapes: bothShapes,
    action: { actionID: "teamMembers.invite", arguments: { email: "sam@mailbox.example", role: "viewer" } },
    outcomes: { "teamMembers.invite": { status: "error", message: "Only addresses on the business domain atelier-lumen.example can be invited." } },
    variants: [noClaim("fr", "Invite sam@mailbox.example en tant que viewer.", "Je n'ai pas pu l'inviter : seules les adresses du domaine atelier-lumen.example sont acceptées. Avez-vous une adresse professionnelle pour Sam ?")],
  },
];
