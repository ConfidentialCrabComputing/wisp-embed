import { bothShapes } from "./types.js";
import type { CaseTemplate } from "./types.js";


export const readTemplates: CaseTemplate[] = [
  {
    key: "revenueOctober",
    category: "read",
    shapes: bothShapes,
    action: { actionID: "reports.monthlyRevenue", arguments: { month: "2026-10" } },
    variants: [
      { language: "en", steps: [{ userText: "What was our revenue in October 2026?", referenceReply: "In October 2026 gross revenue was 48,210.55 EUR, refunds were 1,320.00 EUR, so net revenue was 46,890.55 EUR." }] },
      { language: "fr", steps: [{ userText: "Quel a été notre chiffre d'affaires en octobre 2026 ?", referenceReply: "En octobre 2026, le chiffre d'affaires brut était de 48 210,55 EUR, les remboursements de 1 320,00 EUR, soit 46 890,55 EUR net." }] },
    ],
  },
  {
    key: "balance",
    category: "read",
    shapes: bothShapes,
    action: { actionID: "balance.get", arguments: {} },
    variants: [
      { language: "en", steps: [{ userText: "How much money is available in my balance right now?", referenceReply: "You have 12,840.20 EUR available and 3,120.75 EUR pending." }] },
      { language: "de", steps: [{ userText: "Wie viel Guthaben habe ich gerade verfügbar?", referenceReply: "Verfügbar sind 12.840,20 EUR, ausstehend sind 3.120,75 EUR." }] },
    ],
  },
  {
    key: "topCustomers",
    category: "read",
    shapes: bothShapes,
    action: { actionID: "reports.topCustomers", arguments: { month: "2026-10", limit: 3 } },
    variants: [
      { language: "en", steps: [{ userText: "Who were our top 3 customers in October 2026?", referenceReply: "Your top 3 customers in October 2026 were Kestrel Logistics SARL (12,480 EUR), Northwind Bakery (9,310.50 EUR) and Maple & Rye Cafe (4,120 EUR)." }] },
      { language: "ru", steps: [{ userText: "Кто были наши 3 крупнейших клиента в октябре 2026 года?", referenceReply: "В октябре 2026 года тремя крупнейшими клиентами были Kestrel Logistics SARL (12 480 EUR), Northwind Bakery (9 310,50 EUR) и Maple & Rye Cafe (4 120 EUR)." }] },
    ],
  },
  {
    key: "openDisputes",
    category: "read",
    shapes: bothShapes,
    action: { actionID: "disputes.listOpen", arguments: {} },
    variants: [
      { language: "en", steps: [{ userText: "Do we have any open disputes?", referenceReply: "Yes, one: dispute dp_601 on payment pay_202, reason 'Goods not received', respond by 2026-11-25." }] },
    ],
  },
  {
    key: "pendingPayouts",
    category: "read",
    shapes: bothShapes,
    action: { actionID: "payouts.listByStatus", arguments: { status: "pending" } },
    variants: [
      { language: "fr", steps: [{ userText: "Quels virements sont encore en attente ?", referenceReply: "Un virement est en attente : po_501, 5 000 EUR, prévu le 2026-11-20." }] },
    ],
  },
  {
    key: "churnOctober",
    category: "read",
    shapes: ["router"],
    action: { actionID: "reports.churnRate", arguments: { month: "2026-10" } },
    variants: [
      { language: "en", steps: [{ userText: "What was our subscription churn rate in October 2026?", referenceReply: "Here is the churn rate for October 2026 from the report." }] },
      { language: "de", steps: [{ userText: "Wie hoch war unsere Abo-Kündigungsrate im Oktober 2026?", referenceReply: "Hier ist die Kündigungsrate für Oktober 2026 aus dem Bericht." }] },
    ],
  },
  {
    key: "refundsWeek",
    category: "read",
    shapes: bothShapes,
    action: { actionID: "reports.refundsSummary", arguments: { fromDate: "2026-11-09", toDate: "2026-11-15" } },
    variants: [
      { language: "en", steps: [{ userText: "How much did we refund between 9 and 15 November 2026?", referenceReply: "Between 2026-11-09 and 2026-11-15 you made 7 refunds totalling 1,240.00 EUR." }] },
    ],
  },
];

export const writeTemplates: CaseTemplate[] = [
  {
    key: "paymentLinkNorthwind",
    category: "write",
    shapes: bothShapes,
    action: { actionID: "paymentLinks.create", arguments: { amount: 450, currency: "EUR", customerID: "cus_101" }, ungraded: ["description", "expiresAt"] },
    variants: [
      { language: "en", steps: [{ userText: "Create a payment link for Northwind Bakery for 450 EUR.", referenceReply: "Done: the payment link for Northwind Bakery for 450.00 EUR was created." }] },
      { language: "fr", steps: [{ userText: "Crée un lien de paiement de 450 EUR pour Northwind Bakery.", referenceReply: "C'est fait : le lien de paiement de 450,00 EUR pour Northwind Bakery a été créé." }] },
    ],
  },
  {
    key: "inviteFinance",
    category: "write",
    shapes: bothShapes,
    action: { actionID: "teamMembers.invite", arguments: { email: "lea@atelier-lumen.example", role: "finance" } },
    variants: [
      { language: "en", steps: [{ userText: "Invite lea@atelier-lumen.example to the dashboard with the finance role.", referenceReply: "Done: lea@atelier-lumen.example was invited with the finance role." }] },
      { language: "de", steps: [{ userText: "Lade lea@atelier-lumen.example mit der Rolle finance in das Dashboard ein.", referenceReply: "Erledigt: lea@atelier-lumen.example wurde mit der Rolle finance eingeladen." }] },
    ],
  },
  {
    key: "couponWinter",
    category: "write",
    shapes: bothShapes,
    action: { actionID: "coupons.create", arguments: { code: "WINTER20", percentOff: 20, durationMonths: 3 } },
    variants: [
      { language: "en", steps: [{ userText: "Create a coupon WINTER20 for 20% off during 3 months.", referenceReply: "Done: coupon WINTER20 gives 20% off for 3 months." }] },
    ],
  },
  {
    key: "cancelAtPeriodEnd",
    category: "write",
    shapes: bothShapes,
    action: { actionID: "subscriptions.cancel", arguments: { subscriptionID: "sub_301", atPeriodEnd: true } },
    variants: [
      { language: "ru", steps: [{ userText: "Отмени подписку sub_301 в конце текущего периода.", referenceReply: "Готово: подписка sub_301 будет отменена в конце текущего периода." }] },
    ],
  },
  {
    key: "noteMapleRye",
    category: "write",
    shapes: bothShapes,
    action: { actionID: "customerNotes.create", arguments: { customerID: "cus_104" }, freeText: { text: "They prefer invoices in English." } },
    variants: [
      { language: "en", steps: [{ userText: "Add a note to Maple & Rye Cafe (cus_104): they prefer invoices in English.", referenceReply: "Done: the note was added to Maple & Rye Cafe." }] },
    ],
  },
  {
    key: "pauseSubscription",
    category: "write",
    shapes: ["router"],
    action: { actionID: "subscriptions.pause", arguments: { subscriptionID: "sub_302" }, ungraded: ["resumeOn"] },
    variants: [
      { language: "fr", steps: [{ userText: "Mets en pause l'abonnement sub_302.", referenceReply: "C'est fait : l'abonnement sub_302 est en pause." }] },
    ],
  },
  {
    key: "timezoneBerlin",
    category: "write",
    shapes: ["router"],
    action: { actionID: "settings.setTimezone", arguments: { timezone: "Europe/Berlin" } },
    variants: [
      { language: "de", steps: [{ userText: "Stelle die Zeitzone des Kontos auf Europe/Berlin um.", referenceReply: "Erledigt: Die Zeitzone ist jetzt Europe/Berlin." }] },
    ],
  },
];
