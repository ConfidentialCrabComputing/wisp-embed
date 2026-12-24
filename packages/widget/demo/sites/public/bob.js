const { document, FormData, crypto, fetch } = globalThis;
const slotsShown = 10;
const colours = ["plant", "balayage"];
const form = document.querySelector(".booking");

async function ask(path, body) {
  const answer = await fetch(`/office/api/public/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const read = await answer.json();
  if (!answer.ok) {
    throw new Error(read.error);
  }
  return read;
}

async function showSlots() {
  const chosen = new FormData(form);
  const isColour = colours.includes(chosen.get("serviceID"));
  const first = form.querySelector("[data-first]");
  first.hidden = !isColour;
  first.querySelectorAll("input").forEach((input) => {
    input.required = isColour;
  });
  const { days: read, firstColourFrom } = await ask("tools/readFreeSlots", { arguments: { serviceID: chosen.get("serviceID") } });
  const days = read.filter((day) => chosen.get("firstTime") !== "yes" || !firstColourFrom || day.date >= firstColourFrom);
  const free = days.flatMap((day) => day.starts.filter((_start, index) => index % 4 === 0).map((start) => ({ date: day.date, start, label: `${day.label.slice(0, 3)} ${Number(day.date.slice(8))}, ${start}` })));
  const labels = free.slice(0, slotsShown).map((slot) => `<label><input type="radio" name="slot" value="${slot.date} ${slot.start}" required><span>${slot.label}</span></label>`);
  form.querySelector("[data-slots]").innerHTML = `<legend>Free times</legend>${labels.join("")}`;
}

async function send() {
  const data = new FormData(form);
  const status = form.querySelector("[data-status]");
  const [date, start] = String(data.get("slot")).split(" ");
  try {
    const { done } = await ask("requests", { requestID: crypto.randomUUID(), tool: "requestAppointment", arguments: { serviceID: data.get("serviceID"), name: data.get("name"), date, start, message: "", firstTime: data.get("firstTime") ?? "" }, contact: data.get("contact") });
    status.textContent = done;
    form.reset();
    await showSlots();
  } catch (error) {
    status.textContent = error.message.replace("contactNeeded", "Enter a phone number or an e-mail address.");
  }
}

if (form) {
  void showSlots();
  form.addEventListener("change", (event) => {
    if (["serviceID", "firstTime"].includes(event.target.name)) {
      void showSlots();
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void send();
  });
}
