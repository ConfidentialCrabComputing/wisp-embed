import type { Effect, PropertySchema } from "./types.js";

export interface FieldSpec extends PropertySchema {
  required: boolean;
}

export interface EntitySpec {
  key: string;
  singular: string;
  plural: string;
  fields: Record<string, FieldSpec>;
}

interface CustomActionSpec {
  actionID: string;
  title: string;
  description: string;
  effect: Effect;
  fields: Record<string, FieldSpec>;
}

function field(type: PropertySchema["type"], description: string, required: boolean, values?: string[]): FieldSpec {
  const spec: FieldSpec = { type, description, required };
  if (values) {
    spec.enum = values;
  }
  return spec;
}

export const required = {
  text: (description: string) => field("string", description, true),
  number: (description: string) => field("number", description, true),
  boolean: (description: string) => field("boolean", description, true),
  oneOf: (values: string[], description: string) => field("string", description, true, values),
};

export const optional = {
  text: (description: string) => field("string", description, false),
  number: (description: string) => field("number", description, false),
  integer: (description: string) => field("integer", description, false),
  oneOf: (values: string[], description: string) => field("string", description, false, values),
};

const amount = required.number("Amount in major units, for example 450 for 450.00");
const currency = required.text("ISO 4217 currency code, for example EUR");
const customerID = required.text("Customer ID, for example cus_101");
const date = (description: string) => required.text(`${description} (YYYY-MM-DD)`);
const optionalDate = (description: string) => optional.text(`${description} (YYYY-MM-DD)`);
const roles = ["admin", "finance", "support", "viewer"];
const recipientOrCustomer = "Recipient; the customer email when omitted";
const month = required.text("Calendar month (YYYY-MM)");

function entity(key: string, singular: string, plural: string, fields: Record<string, FieldSpec>): EntitySpec {
  return { key, singular, plural, fields };
}

export const entities: EntitySpec[] = [
  entity("customers", "customer", "customers", { name: required.text("Customer name"), email: required.text("Billing email"), country: optional.text("ISO country code") }),
  entity("payments", "payment", "payments", { amount, currency, customerID, description: optional.text("Payment description") }),
  entity("refunds", "refund", "refunds", { paymentID: required.text("Payment ID, for example pay_201"), amount: optional.number("Amount to refund; the full payment when omitted"), reason: optional.oneOf(["duplicate", "fraudulent", "requestedByCustomer"], "Refund reason") }),
  entity("paymentLinks", "payment link", "payment links", { amount, currency, customerID, description: optional.text("What the payment is for"), expiresAt: optionalDate("Expiry date") }),
  entity("invoices", "invoice", "invoices", { customerID, amount, currency, dueDate: date("Due date"), reference: optional.text("Invoice number shown to the customer") }),
  entity("subscriptions", "subscription", "subscriptions", { customerID, planID: required.text("Plan ID, for example plan_pro_monthly"), startDate: optionalDate("Start date") }),
  entity("plans", "plan", "plans", { name: required.text("Plan name"), amount, currency, interval: required.oneOf(["month", "year"], "Billing interval") }),
  entity("coupons", "coupon", "coupons", { code: required.text("Coupon code customers type"), percentOff: required.number("Discount in percent"), durationMonths: optional.integer("Months the discount lasts") }),
  entity("payouts", "payout", "payouts", { amount, currency, scheduledFor: optionalDate("Payout date") }),
  entity("disputes", "dispute", "disputes", { paymentID: required.text("Disputed payment ID"), reason: optional.text("Dispute reason") }),
  entity("products", "product", "products", { name: required.text("Product name"), price: required.number("Unit price in major units"), currency }),
  entity("webhooks", "webhook endpoint", "webhook endpoints", { url: required.text("HTTPS endpoint URL"), events: required.text("Comma-separated event types") }),
  entity("teamMembers", "team member", "team members", { email: required.text("Email of the team member"), role: required.oneOf(roles, "Dashboard role") }),
  entity("apiKeys", "API key", "API keys", { name: required.text("Key name"), environment: required.oneOf(["test", "live"], "Environment") }),
  entity("taxRates", "tax rate", "tax rates", { name: required.text("Tax rate name"), percentage: required.number("Rate in percent"), country: required.text("ISO country code") }),
  entity("bankAccounts", "bank account", "bank accounts", { iban: required.text("IBAN"), holderName: required.text("Account holder name") }),
  entity("customerNotes", "customer note", "customer notes", { customerID, text: required.text("Note text") }),
  entity("checkoutPages", "checkout page", "checkout pages", { title: required.text("Page title"), productID: required.text("Product ID") }),
  entity("savedReports", "saved report", "saved reports", { name: required.text("Report name"), metric: required.oneOf(["revenue", "refunds", "churn"], "Metric") }),
  entity("shippingRates", "shipping rate", "shipping rates", { name: required.text("Shipping rate name"), amount, currency }),
];

function custom(actionID: string, title: string, effect: Effect, description: string, fields: Record<string, FieldSpec>): CustomActionSpec {
  return { actionID, title, description, effect, fields };
}

const identifierOf = (entityName: string) => required.text(`${entityName} ID`);

export const customActions: CustomActionSpec[] = [
  custom("payments.capture", "Capture an authorized payment", "write", "Captures a payment that was only authorized.", { paymentID: identifierOf("Payment") }),
  custom("payments.sendReceipt", "Send a payment receipt", "write", "Emails the receipt of a payment.", { paymentID: identifierOf("Payment"), email: optional.text(recipientOrCustomer) }),
  custom("reports.monthlyRevenue", "Get monthly revenue", "read", "Returns gross revenue, refunds and net revenue for one month.", { month }),
  custom("reports.revenueByCountry", "Get revenue by country", "read", "Returns revenue for one month split by customer country.", { month }),
  custom("reports.refundsSummary", "Get refunds summary", "read", "Returns the number and total amount of refunds between two dates.", { fromDate: date("First day"), toDate: date("Last day") }),
  custom("reports.topCustomers", "Get top customers", "read", "Returns the customers with the highest revenue in a month.", { month, limit: optional.integer("How many customers") }),
  custom("reports.churnRate", "Get churn rate", "read", "Returns the subscription churn rate for a month.", { month }),
  custom("reports.mrr", "Get monthly recurring revenue", "read", "Returns current monthly recurring revenue.", {}),
  custom("balance.get", "Get account balance", "read", "Returns available and pending balance.", {}),
  custom("balance.history", "Get balance history", "read", "Returns balance movements between two dates.", { fromDate: date("First day"), toDate: date("Last day") }),
  custom("paymentLinks.send", "Send a payment link", "write", "Emails an existing payment link to a recipient.", { paymentLinkID: identifierOf("Payment link"), email: required.text("Recipient email") }),
  custom("paymentLinks.deactivate", "Deactivate a payment link", "write", "Stops a payment link from accepting payments.", { paymentLinkID: identifierOf("Payment link") }),
  custom("invoices.send", "Send an invoice", "write", "Emails an invoice to the customer.", { invoiceID: identifierOf("Invoice"), email: optional.text(recipientOrCustomer) }),
  custom("invoices.markPaid", "Mark an invoice as paid", "write", "Records an invoice as paid outside the platform.", { invoiceID: identifierOf("Invoice") }),
  custom("invoices.void", "Void an invoice", "write", "Voids an open invoice.", { invoiceID: identifierOf("Invoice"), reason: optional.text("Why it is voided") }),
  custom("invoices.remind", "Send an invoice reminder", "write", "Sends a payment reminder for an unpaid invoice.", { invoiceID: identifierOf("Invoice") }),
  custom("invoices.downloadPDF", "Download an invoice PDF", "read", "Returns a download URL for an invoice PDF.", { invoiceID: identifierOf("Invoice") }),
  custom("subscriptions.cancel", "Cancel a subscription", "write", "Cancels a subscription now or at the end of the period.", { subscriptionID: identifierOf("Subscription"), atPeriodEnd: required.boolean("Cancel at the end of the current period") }),
  custom("subscriptions.pause", "Pause a subscription", "write", "Pauses billing of a subscription.", { subscriptionID: identifierOf("Subscription"), resumeOn: optionalDate("Resume date") }),
  custom("subscriptions.resume", "Resume a subscription", "write", "Resumes a paused subscription.", { subscriptionID: identifierOf("Subscription") }),
  custom("subscriptions.changePlan", "Change a subscription plan", "write", "Moves a subscription to another plan.", { subscriptionID: identifierOf("Subscription"), planID: identifierOf("Plan") }),
  custom("subscriptions.listPastDue", "List past-due subscriptions", "read", "Returns subscriptions with a failed renewal.", {}),
  custom("coupons.applyToSubscription", "Apply a coupon to a subscription", "write", "Applies a coupon to an existing subscription.", { couponID: identifierOf("Coupon"), subscriptionID: identifierOf("Subscription") }),
  custom("payouts.cancel", "Cancel a payout", "write", "Cancels a pending payout.", { payoutID: identifierOf("Payout") }),
  custom("payouts.listByStatus", "List payouts by status", "read", "Returns payouts with a given status.", { status: required.oneOf(["pending", "paid", "failed"], "Payout status") }),
  custom("disputes.submitEvidence", "Submit dispute evidence", "write", "Submits evidence for a dispute.", { disputeID: identifierOf("Dispute"), text: required.text("Evidence text") }),
  custom("disputes.accept", "Accept a dispute", "write", "Accepts a dispute and gives up the funds.", { disputeID: identifierOf("Dispute") }),
  custom("disputes.listOpen", "List open disputes", "read", "Returns disputes waiting for a response.", {}),
  custom("customers.merge", "Merge two customers", "write", "Moves all data of one customer into another.", { sourceCustomerID: identifierOf("Customer to merge"), targetCustomerID: identifierOf("Customer to keep") }),
  custom("customers.export", "Export customers", "read", "Returns a download URL for all customers.", { format: required.oneOf(["csv", "xlsx"], "File format") }),
  custom("customers.sendStatement", "Send a customer statement", "write", "Emails a monthly statement to a customer.", { customerID, month }),
  custom("teamMembers.invite", "Invite a team member", "write", "Invites a colleague to the dashboard.", { email: required.text("Email of the colleague"), role: required.oneOf(roles, "Dashboard role") }),
  custom("teamMembers.changeRole", "Change a team member role", "write", "Changes the dashboard role of a team member.", { teamMemberID: identifierOf("Team member"), role: required.oneOf(roles, "Dashboard role") }),
  custom("teamMembers.resendInvite", "Resend a team invitation", "write", "Sends the invitation email again.", { teamMemberID: identifierOf("Team member") }),
  custom("apiKeys.rotate", "Rotate an API key", "write", "Replaces an API key with a new secret.", { apiKeyID: identifierOf("API key") }),
  custom("webhooks.sendTest", "Send a test webhook", "write", "Sends a test event to a webhook endpoint.", { webhookID: identifierOf("Webhook endpoint") }),
  custom("webhooks.replayEvent", "Replay a webhook event", "write", "Sends one past event to a webhook endpoint again.", { webhookID: identifierOf("Webhook endpoint"), eventID: identifierOf("Event") }),
  custom("events.search", "Search account events", "read", "Returns account events by type and date.", { type: optional.text("Event type"), fromDate: optionalDate("First day") }),
  custom("businessProfile.get", "Get business profile", "read", "Returns the business name, address and support email.", {}),
  custom("businessProfile.updateAddress", "Update business address", "write", "Changes the business address on invoices.", { street: required.text("Street"), city: required.text("City"), postalCode: required.text("Postal code"), country: required.text("ISO country code") }),
  custom("notificationSettings.get", "Get notification settings", "read", "Returns email alert settings.", {}),
  custom("notificationSettings.setEmailAlerts", "Set email alerts", "write", "Turns email alerts on or off.", { enabled: required.boolean("Whether alerts are on"), email: optional.text("Alert email") }),
  custom("settings.changeDefaultCurrency", "Change default currency", "write", "Changes the default currency of new prices.", { currency }),
  custom("settings.setTimezone", "Set account timezone", "write", "Changes the timezone used in reports.", { timezone: required.text("IANA timezone, for example Europe/Paris") }),
  custom("products.archive", "Archive a product", "write", "Hides a product from new sales.", { productID: identifierOf("Product") }),
  custom("products.duplicate", "Duplicate a product", "write", "Creates a copy of a product.", { productID: identifierOf("Product"), name: required.text("Name of the copy") }),
  custom("plans.archive", "Archive a plan", "write", "Stops new subscriptions to a plan.", { planID: identifierOf("Plan") }),
  custom("checkoutPages.publish", "Publish a checkout page", "write", "Makes a checkout page public.", { checkoutPageID: identifierOf("Checkout page") }),
  custom("taxRates.applyToProduct", "Apply a tax rate to a product", "write", "Adds a tax rate to a product price.", { taxRateID: identifierOf("Tax rate"), productID: identifierOf("Product") }),
  custom("savedReports.run", "Run a saved report", "read", "Runs a saved report and returns its rows.", { savedReportID: identifierOf("Saved report") }),
];

export const directToolNames: Record<string, string> = {
  "customers.list": "listCustomers",
  "customers.get": "getCustomer",
  "customers.create": "createCustomer",
  "customers.delete": "deleteCustomer",
  "payments.list": "listPayments",
  "payments.get": "getPayment",
  "refunds.create": "createRefund",
  "paymentLinks.create": "createPaymentLink",
  "paymentLinks.send": "sendPaymentLink",
  "invoices.create": "createInvoice",
  "invoices.send": "sendInvoice",
  "invoices.list": "listInvoices",
  "subscriptions.get": "getSubscription",
  "subscriptions.cancel": "cancelSubscription",
  "subscriptions.changePlan": "changeSubscriptionPlan",
  "reports.monthlyRevenue": "getMonthlyRevenue",
  "reports.refundsSummary": "getRefundsSummary",
  "reports.topCustomers": "getTopCustomers",
  "balance.get": "getBalance",
  "payouts.listByStatus": "listPayouts",
  "disputes.listOpen": "listOpenDisputes",
  "teamMembers.invite": "inviteTeamMember",
  "coupons.create": "createCoupon",
  "customerNotes.create": "addCustomerNote",
  "plans.list": "listPlans",
};
