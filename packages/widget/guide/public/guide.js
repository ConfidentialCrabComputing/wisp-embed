const { clearTimeout, document, fetch, localStorage, navigator, setInterval, setTimeout } = globalThis;
const all = (selector) => [...document.querySelectorAll(selector)];
const one = (selector) => document.querySelector(selector);
const statusEveryMs = 10_000;
const searchDelayMs = 120;
const copiedMs = 1400;
const notesKey = "wispGuideNotes";

async function copy(button, text) {
  const label = button.textContent;
  await navigator.clipboard.writeText(text);
  button.textContent = "Copié";
  setTimeout(() => (button.textContent = label), copiedMs);
}

for (const button of all("[data-copy]")) {
  button.addEventListener("click", () => {
    if (button.textContent !== "Copié") {
      void copy(button, button.dataset.copy);
    }
  });
}

const places = all("[data-place]");

async function showStatus() {
  const up = await (await fetch("/status")).json();
  const states = Object.values(up);
  for (const place of places) {
    const [state, words] = [["no", "Éteint"], ["yes", "En marche"]][Number(up[place.dataset.place])];
    place.dataset.up = state;
    place.querySelector(".light").title = words;
  }
  const down = states.filter((isUp) => !isUp).length;
  let words = "Tout est en marche. Cliquez sur une image pour ouvrir.";
  if (down > 0) {
    words = `${states.length - down} adresses sur ${states.length} répondent.`;
  }
  if (one("#state").textContent !== words) {
    one("#state").textContent = words;
  }
  one("#down").hidden = down === 0;
}

if (places.length > 0) {
  const refresh = () => {
    if (!document.hidden) {
      showStatus().catch(() => (one("#state").textContent = "Le guide ne répond plus. Relancez-le, puis rechargez la page."));
    }
  };
  refresh();
  setInterval(refresh, statusEveryMs);
  document.addEventListener("visibilitychange", refresh);
}

const field = one(".search input");
const results = one("#resultats");
let asked = 0;

function resultLink({ kind, title, href, extract }) {
  const link = document.createElement("a");
  link.href = href;
  if (href.startsWith("http")) {
    link.target = "_blank";
  }
  const parts = [["span", kind], ["b", title], ["small", extract]].map(([tag, text]) => {
    const part = document.createElement(tag);
    part.textContent = text;
    return part;
  });
  link.append(...parts);
  return link;
}

async function find() {
  asked += 1;
  const mine = asked;
  const text = field.value.trim();
  if (text === "") {
    results.hidden = true;
    return;
  }
  const found = await (await fetch(`/search?q=${encodeURIComponent(text)}`)).json();
  if (mine !== asked) {
    return;
  }
  results.replaceChildren(...found.map(resultLink));
  if (found.length === 0) {
    const none = document.createElement("p");
    none.textContent = "Rien trouvé. Essayez un seul mot, comme « stock » ou « promo ».";
    results.append(none);
  }
  results.hidden = false;
}

let typing;
field.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(find, searchDelayMs);
});
field.addEventListener("focus", find);
document.addEventListener("click", (event) => {
  if (!event.target.closest(".search") || event.target.closest("#resultats a")) {
    results.hidden = true;
  }
});
document.addEventListener("keydown", (event) => {
  const isTyping = event.target.matches("input, textarea");
  if (event.key === "/" && !isTyping) {
    event.preventDefault();
    field.focus();
  }
  if (event.key === "Escape" && !results.hidden) {
    results.hidden = true;
    field.blur();
  }
  const links = [...results.querySelectorAll("a")];
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step && !results.hidden && links.length > 0 && event.target.closest(".search")) {
    event.preventDefault();
    const next = links.indexOf(document.activeElement) + step;
    [field, ...links][Math.min(links.length, Math.max(0, next + 1))].focus();
  }
  if (event.key === "Enter" && event.target === field && links.length > 0) {
    links[0].click();
  }
});

const scenarios = all(".scenario");

function readNotes() {
  try {
    return JSON.parse(localStorage.getItem(notesKey)) ?? {};
  } catch {
    return {};
  }
}

function showNotes() {
  const notes = readNotes();
  for (const scenario of scenarios) {
    const { verdict = "", text = "" } = notes[scenario.id] ?? {};
    scenario.dataset.verdict = verdict;
    for (const button of scenario.querySelectorAll(".verdict button")) {
      button.setAttribute("aria-pressed", String(button.dataset.verdict === verdict));
    }
    const area = scenario.querySelector("textarea");
    area.hidden = verdict !== "problem";
    if (area.value !== text) {
      area.value = text;
    }
  }
  const problems = scenarios.filter((scenario) => scenario.dataset.verdict === "problem").length;
  const done = scenarios.filter((scenario) => scenario.dataset.verdict !== "").length;
  let words = `${done} sur ${scenarios.length}`;
  if (problems > 0) {
    words += `, dont ${problems} avec un problème`;
  }
  one("#score").textContent = words;
}

function note(scenarioID, change) {
  const notes = readNotes();
  notes[scenarioID] = { ...notes[scenarioID], ...change };
  localStorage.setItem(notesKey, JSON.stringify(notes));
  showNotes();
}

if (scenarios.length > 0) {
  showNotes();
  for (const scenario of scenarios) {
    for (const button of scenario.querySelectorAll(".verdict button")) {
      button.addEventListener("click", () => {
        const verdict = [button.dataset.verdict, ""][Number(button.getAttribute("aria-pressed") === "true")];
        note(scenario.id, { verdict });
        if (verdict === "problem") {
          scenario.querySelector("textarea").focus();
        }
      });
    }
    scenario.querySelector("textarea").addEventListener("input", (event) => note(scenario.id, { text: event.target.value }));
  }
  one("#send").addEventListener("click", (event) => {
    const notes = readNotes();
    const lines = scenarios.map((scenario) => {
      const { verdict = "", text = "" } = notes[scenario.id] ?? {};
      const words = { ok: "ça marche", problem: `PROBLÈME. ${text}`.trim() }[verdict] ?? "pas testé";
      return `- ${scenario.dataset.title} (${scenario.id}) : ${words}`;
    });
    void copy(event.currentTarget, `Mes retours de test\n\n${lines.join("\n")}`);
  });
  const clear = one("#clear");
  clear.addEventListener("click", () => {
    if (clear.dataset.sure !== "yes") {
      clear.dataset.sure = "yes";
      clear.textContent = "Vraiment tout effacer ?";
      return;
    }
    localStorage.removeItem(notesKey);
    clear.dataset.sure = "";
    clear.textContent = "Tout remettre à zéro";
    showNotes();
  });
}

const capture = one("#capture");
if (capture) {
  for (const link of all("a.shot")) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      capture.querySelector("img").src = link.getAttribute("href");
      capture.showModal();
    });
  }
  capture.addEventListener("click", (event) => {
    if (event.target.tagName !== "IMG") {
      capture.close();
    }
  });
}
