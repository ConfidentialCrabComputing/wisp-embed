const { document, FormData, crypto, fetch } = globalThis;

document.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  const status = event.target.querySelector("[data-status]");
  const answers = { names: data.get("names"), coming: event.submitter?.value === "yes", companions: data.get("companions"), diet: data.get("diet"), arrival: data.get("arrival"), message: data.get("message") };
  const sent = await fetch("/office/api/public/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestID: crypto.randomUUID(), tool: "sendAnswer", arguments: answers, contact: data.get("contact") }) });
  const read = await sent.json();
  if (!sent.ok) {
    status.textContent = String(read.error).replace("contactNeeded", "Enter an e-mail address or a phone number.");
    return;
  }
  status.textContent = `Thank you, ${data.get("names")}. ${read.done}`;
  event.target.reset();
});
