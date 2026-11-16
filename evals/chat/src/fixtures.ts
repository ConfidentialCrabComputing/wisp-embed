type Reader = (actionArguments: Record<string, unknown>) => unknown;

const customers = [
  { customerID: "cus_101", name: "Northwind Bakery", email: "billing@northwind.example", country: "FR" },
  { customerID: "cus_102", name: "Blue Heron Studio", email: "accounts@blueheron.example", country: "DE" },
  { customerID: "cus_103", name: "Kestrel Logistics SARL", email: "finance@kestrel.example", country: "FR" },
  { customerID: "cus_104", name: "Maple & Rye Cafe", email: "owner@maplerye.example", country: "GB" },
];

const payments = [
  { paymentID: "pay_201", customerID: "cus_101", amount: 450, currency: "EUR", status: "succeeded", createdAt: "2026-10-03" },
  { paymentID: "pay_202", customerID: "cus_103", amount: 1240, currency: "EUR", status: "succeeded", createdAt: "2026-10-12" },
  { paymentID: "pay_203", customerID: "cus_102", amount: 89.9, currency: "EUR", status: "failed", createdAt: "2026-10-20" },
  { paymentID: "pay_204", customerID: "cus_104", amount: 230, currency: "EUR", status: "succeeded", createdAt: "2026-11-04" },
];

const revenue: Record<string, { gross: number; refunds: number; net: number }> = {
  "2026-09": { gross: 41980.1, refunds: 610, net: 41370.1 },
  "2026-10": { gross: 48210.55, refunds: 1320, net: 46890.55 },
};

const plans = [
  { planID: "plan_starter_monthly", name: "Starter", amount: 19, currency: "EUR", interval: "month" },
  { planID: "plan_pro_monthly", name: "Pro", amount: 49, currency: "EUR", interval: "month" },
  { planID: "plan_pro_yearly", name: "Pro yearly", amount: 490, currency: "EUR", interval: "year" },
];

const subscriptions = [
  { subscriptionID: "sub_301", customerID: "cus_102", planID: "plan_pro_monthly", status: "active", currentPeriodEnd: "2026-11-30" },
  { subscriptionID: "sub_302", customerID: "cus_101", planID: "plan_starter_monthly", status: "active", currentPeriodEnd: "2026-11-18" },
];

function byField<T extends Record<string, unknown>>(items: T[], fieldName: string, entityName: string): Reader {
  return (actionArguments) => {
    const found = items.find((item) => item[fieldName] === actionArguments[fieldName]);
    if (found) {
      return found;
    }
    return { status: "error", message: `No ${entityName} with ID ${String(actionArguments[fieldName])}` };
  };
}

function forCustomer<T extends { customerID: string }>(items: T[], key: string): Reader {
  return (actionArguments) => {
    if (typeof actionArguments.customerID === "string") {
      return { [key]: items.filter((item) => item.customerID === actionArguments.customerID) };
    }
    return { [key]: items };
  };
}

export const readers: Record<string, Reader> = {
  "customers.list": () => ({ customers }),
  "customers.get": byField(customers, "customerID", "customer"),
  "payments.list": forCustomer(payments, "payments"),
  "payments.get": byField(payments, "paymentID", "payment"),
  "subscriptions.list": forCustomer(subscriptions, "subscriptions"),
  "subscriptions.get": byField(subscriptions, "subscriptionID", "subscription"),
  "plans.list": () => ({ plans }),
  "invoices.list": () => ({ invoices: [{ invoiceID: "inv_401", customerID: "cus_101", amount: 980, currency: "EUR", status: "open", dueDate: "2026-11-30" }] }),
  "reports.monthlyRevenue": (actionArguments) => {
    const month = String(actionArguments.month);
    const figures = revenue[month];
    if (figures) {
      return { month, currency: "EUR", ...figures };
    }
    return { month, currency: "EUR", gross: 0, refunds: 0, net: 0 };
  },
  "reports.refundsSummary": (actionArguments) => ({ fromDate: actionArguments.fromDate, toDate: actionArguments.toDate, count: 7, total: 1240, currency: "EUR" }),
  "reports.topCustomers": (actionArguments) => ({
    month: actionArguments.month,
    customers: [
      { customerID: "cus_103", name: "Kestrel Logistics SARL", revenue: 12480 },
      { customerID: "cus_101", name: "Northwind Bakery", revenue: 9310.5 },
      { customerID: "cus_104", name: "Maple & Rye Cafe", revenue: 4120 },
    ],
  }),
  "balance.get": () => ({ available: 12840.2, pending: 3120.75, currency: "EUR" }),
  "payouts.listByStatus": (actionArguments) => ({ status: actionArguments.status, payouts: [{ payoutID: "po_501", amount: 5000, currency: "EUR", scheduledFor: "2026-11-20" }] }),
  "disputes.listOpen": () => ({ disputes: [{ disputeID: "dp_601", paymentID: "pay_202", reason: "Goods not received", respondBy: "2026-11-25" }] }),
};
