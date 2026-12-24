const { document, location, FormData, URLSearchParams, crypto, fetch } = globalThis;
const slotsShown = 10;
const counter = document.querySelector("[data-counter]");
const form = document.querySelector(".booking");
const twoDigits = (number) => String(number).padStart(2, "0");
const isoDate = (date) => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
const spoken = (date, options) => new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", options);

async function ask(path, body) {
  const answer = await fetch(`/office/api/public/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const read = await answer.json();
  if (!answer.ok) {
    throw new Error(read.error);
  }
  return read;
}

function element(name, text, attributes = {}) {
  const made = document.createElement(name);
  made.textContent = text;
  Object.entries(attributes).forEach(([key, value]) => made.setAttribute(key, value));
  return made;
}

function daysText(count) {
  if (count === 1) {
    return "1 day";
  }
  return `${count} days`;
}

function startCounter() {
  const today = isoDate(new Date());
  const days = counter.querySelector("[data-days]");
  const result = counter.querySelector("[data-result]");
  const shown = new Date();
  shown.setDate(1);
  let letter = counter.querySelector("[data-letter]");
  let received = "";
  let count;
  let asked = 0;

  const draw = () => {
    const month = `${shown.getFullYear()}-${twoDigits(shown.getMonth() + 1)}`;
    counter.querySelector("[data-month]").textContent = shown.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    const before = (shown.getDay() + 6) % 7;
    const length = new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate();
    const buttons = Array.from({ length }, (_, index) => {
      const date = `${month}-${twoDigits(index + 1)}`;
      const button = element("button", String(index + 1), { type: "button", "data-day": date, "aria-label": spoken(date, { weekday: "long", day: "numeric", month: "long" }), "aria-pressed": String(date === received) });
      button.disabled = date > today;
      button.toggleAttribute("data-today", date === today);
      button.toggleAttribute("data-last", date === count?.lastDay);
      return button;
    });
    buttons[0].style.gridColumnStart = String(before + 1);
    days.replaceChildren(...buttons);
  };

  const strip = () => {
    const line = element("div", "", { class: "strip" });
    const gone = Math.min(count.daysInAll, Math.max(0, count.daysInAll - count.daysLeft));
    line.style.setProperty("--gone", `${(100 * gone) / Math.max(1, count.daysInAll)}%`);
    line.append(element("span", spoken(count.receivedOn, { day: "numeric", month: "short" })), element("span", spoken(count.lastDay, { day: "numeric", month: "short", year: "numeric" })));
    return line;
  };

  const tell = () => {
    if (!count) {
      result.replaceChildren(element("p", letter.dataset.ask, { class: "ask" }));
      return;
    }
    let left = `${daysText(count.daysLeft)} left`;
    let advice = "Enough time to choose well. Not enough to forget.";
    if (count.daysLeft <= 30) {
      advice = "This is close. Take the first free hour.";
    }
    if (count.daysLeft === 0) {
      left = "Today";
      advice = "Call us now.";
    }
    if (count.passed) {
      left = `${daysText(-count.daysLeft)} too late`;
      advice = "A few limits can be reopened. Call us today.";
    }
    const links = element("p", "", { class: "steps" });
    const query = new URLSearchParams({ area: letter.dataset.area, letter: count.letter, receivedOn: count.receivedOn });
    links.append(element("a", "Choose a time", { class: "button", href: `/book?${query}` }), element("button", "Ask Colette", { type: "button", "data-wisp-open": "" }));
    result.toggleAttribute("data-close", count.daysLeft <= 30);
    result.replaceChildren(element("p", left, { class: "left" }), element("p", `Last day to ${count.what}: ${count.lastDayText}.`), strip(), element("p", `${count.rule} ${advice}`, { class: "small" }), links);
    globalThis.Wisp?.setContext({ Today: spoken(today, { weekday: "long", day: "numeric", month: "long", year: "numeric" }), "Counted on the page": `${letter.textContent}, day ${count.receivedOn}`, "Last day to act": count.lastDayText, "Days left": count.daysLeft });
  };

  const read = async () => {
    asked += 1;
    const turn = asked;
    try {
      const answer = await ask("tools/readTimeLimit", { arguments: { letter: letter.dataset.letter, receivedOn: received } });
      if (turn === asked) {
        count = answer;
        draw();
        tell();
      }
    } catch {
      result.replaceChildren(element("p", "The count did not work. Try again, or call us.", { class: "ask" }));
    }
  };

  counter.addEventListener("click", (event) => {
    const chosen = event.target.closest("[data-letter]");
    const move = event.target.closest("[data-move]");
    const day = event.target.closest("[data-day]");
    if (chosen) {
      letter = chosen;
      counter.querySelectorAll("[data-letter]").forEach((button) => button.setAttribute("aria-pressed", String(button === chosen)));
      if (received === "") {
        tell();
        return;
      }
      void read();
    }
    if (move) {
      shown.setMonth(shown.getMonth() + Number(move.dataset.move));
      draw();
    }
    if (day) {
      received = day.dataset.day;
      days.querySelectorAll("[data-day]").forEach((button) => button.setAttribute("aria-pressed", String(button === day)));
      void read().then(() => days.querySelector(`[data-day="${received}"]`)?.focus({ preventScroll: true }));
    }
  });
  draw();
}

async function showSlots() {
  const { days } = await ask("tools/readFreeSlots", { arguments: { serviceID: new FormData(form).get("serviceID") } });
  const free = days.flatMap((day) => day.starts.filter((_start, index) => index % 4 === 0).map((start) => ({ value: `${day.date} ${start}`, label: `${day.label.slice(0, 3)} ${Number(day.date.slice(8))}, ${start}` })));
  const labels = free.slice(0, slotsShown).map((slot) => `<label><input type="radio" name="slot" value="${slot.value}" required><span>${slot.label}</span></label>`);
  form.querySelector("[data-slots]").innerHTML = `<legend>Free times</legend>${labels.join("")}`;
}

async function send() {
  const data = Object.fromEntries(new FormData(form));
  const status = form.querySelector("[data-status]");
  const [date, start] = String(data.slot).split(" ");
  const { serviceID, area, name, otherSide, letter, receivedOn } = data;
  try {
    const { done } = await ask("requests", { requestID: crypto.randomUUID(), tool: "requestAppointment", arguments: { serviceID, area, name, otherSide, letter, receivedOn, date, start, message: "" }, contact: data.contact });
    status.textContent = done;
    form.querySelector("button[type=submit]").disabled = true;
  } catch (error) {
    status.textContent = error.message.replace("contactNeeded", "Enter a phone number or an e-mail address.");
    await showSlots();
  }
}

function startBooking() {
  const given = new URLSearchParams(location.search);
  const area = [...form.querySelectorAll("[name=area]")].find((input) => input.value === given.get("area"));
  if (area) {
    area.checked = true;
  }
  if (given.get("letter") && given.get("receivedOn")) {
    form.elements.letter.value = given.get("letter");
    form.elements.receivedOn.value = given.get("receivedOn");
    const carried = form.querySelector("[data-carried]");
    carried.textContent = `We keep the day you counted from: ${spoken(given.get("receivedOn"), { day: "numeric", month: "long", year: "numeric" })}.`;
    carried.hidden = false;
  }
  void showSlots();
  form.addEventListener("change", (event) => {
    if (event.target.name === "serviceID") {
      void showSlots();
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void send();
  });
}

if (counter) {
  startCounter();
}
if (form) {
  startBooking();
}
