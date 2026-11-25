import { useEffect } from "react";
import { invoiceContext, useSelectedInvoice } from "../host/invoiceStore.js";
import type { Invoice } from "../host/invoiceStore.js";

export function useSharedInvoice(conversationID: string | undefined, sendContextualUpdate: (text: string) => Promise<void>): Invoice | undefined {
  const invoice = useSelectedInvoice();
  let text: string | undefined;
  if (invoice) {
    text = invoiceContext(invoice);
  }
  useEffect(() => {
    if (!conversationID || !text) {
      return;
    }
    sendContextualUpdate(text).catch((error: unknown) => console.warn("The Contextual Update was not sent", error));
  }, [conversationID, text, sendContextualUpdate]);
  return invoice;
}
