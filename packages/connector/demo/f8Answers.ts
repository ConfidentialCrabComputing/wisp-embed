import type { Arguments, Collections, PreparedChange } from "../node/business.js";
import { BusinessRefusal, find, text } from "../node/business.js";
import { howTold, isEmail, outgoing } from "../node/outbox.js";
import type { ShopProduct, ShopRequest } from "./f8.js";

/** Answers a question or a trade-in request of a visitor. The request leaves the list once the answer is approved. */
export function answerQuestion(data: Collections, args: Arguments): PreparedChange {
  const request = find<ShopRequest>(data, "requests", text(args, "requestID"), "This request does not exist.");
  if (request.state !== "open" || request.kind === "restock") {
    throw new BusinessRefusal("This request does not wait for an answer.");
  }
  const about = (data.products as ShopProduct[] | undefined)?.find((item) => item.recordID === request.productID)?.name ?? "your message";
  return {
    title: `Answer about ${about}`,
    note: howTold(request.contact),
    about: [{ label: "To", value: request.contact }, { label: "They wrote", value: request.message }],
    fields: [{ name: "body", label: "Answer", kind: "longText", before: null, value: text(args, "message") || "Hello,", editable: true }],
    outcomes: [{ key: "send", label: ["Approve, and call them", "Approve and send"][Number(isEmail(request.contact))] ?? "" }],
    final: true,
    reads: [{ collection: "requests", recordID: request.recordID }],
    writes: (values) => [
      { collection: "requests", recordID: request.recordID, changes: { state: "done" } },
      ...outgoing(request.contact, `F/8 Supply: ${about}`, String(values.body), { collection: "requests", recordID: request.recordID, version: request.version + 1 }),
    ],
    summary: () => `Answered about ${about}`,
  };
}
