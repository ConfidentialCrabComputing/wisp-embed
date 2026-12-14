import { consentText, humanPhrases, latencyRange } from "./humanDataset.js";

function languageOption(language: string, index: number): string {
  let checked = "";
  if (index === 0) {
    checked = " checked";
  }
  return `<label><input type="radio" name="language" value="${language}"${checked}><span>${language}</span></label>`;
}

export function humanPage(token: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Dictation: human recordings</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 48rem; margin: 3rem auto; padding: 0 1rem; color: #1d1d1f; }
  .note { background: #f5f5f7; border-radius: 8px; padding: 0.75rem 1rem; }
  button, select, input[type=text] { font: inherit; padding: 0.5rem 0.9rem; border-radius: 8px; border: 1px solid #1d1d1f; }
  button { background: #1d1d1f; color: white; cursor: pointer; }
  button[aria-pressed="true"] { background: #c4314b; border-color: #c4314b; }
  button:disabled { opacity: 0.4; cursor: default; }
  li { display: grid; grid-template-columns: 1fr auto; gap: 0.25rem 1rem; align-items: center; padding: 0.75rem 0; border-bottom: 1px solid #ddd; }
  .meta { color: #6e6e73; font-size: 0.9rem; }
  .done { color: #1a7f37; }
  .bad { color: #c4314b; }
  [hidden] { display: none; }
  input[type=checkbox] { accent-color: #1d1d1f; }
  .languages { border: 0; padding: 0; margin: 1rem 0; display: flex; gap: 0.5rem; align-items: center; }
  .languages legend { float: left; margin-right: 0.5rem; }
  .languages input { position: absolute; opacity: 0; }
  .languages span { display: inline-block; padding: 0.35rem 0.9rem; border-radius: 999px; border: 1px solid #1d1d1f; cursor: pointer; }
  .languages input:checked + span { background: #1d1d1f; color: white; }
  .languages input:focus-visible + span { outline: 2px solid #0071e3; outline-offset: 2px; }
</style>
<h1>Dictation: human recordings</h1>
<form id="consent">
  <p><label>Your alias (2 to 20 lowercase letters or digits, no real name) <input type="text" id="speaker" pattern="[a-z0-9]{2,20}" required></label></p>
  <fieldset class="languages"><legend>Language</legend>${[...new Set(humanPhrases.map((phrase) => phrase.language))].map(languageOption).join("")}</fieldset>
  <p class="note"><label><input type="checkbox" id="agree" required> ${consentText}</label></p>
  <p><button type="submit">Start</button></p>
</form>
<section id="session" hidden>
  <p class="note">Read each phrase in your normal voice, as you would dictate it. Press Record, read, then press Stop. You can record a phrase again. <span id="browser"></span></p>
  <ol id="phrases"></ol>
</section>
<p id="status" class="meta" aria-live="polite"></p>
<script type="module">
const token = ${JSON.stringify(token)};
const latencyRange = ${JSON.stringify(latencyRange)};
const phrases = ${JSON.stringify(humanPhrases)};
const status = document.getElementById("status");
let speaker = "";
let active = null;

function recordedContainer() {
  if (MediaRecorder.isTypeSupported("audio/webm")) {
    return "webm";
  }
  return "mp4";
}

function containerOf(mimeType) {
  if (mimeType.startsWith("audio/webm")) {
    return "webm";
  }
  return "mp4";
}

async function post(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "x-recorder-token": token }, body });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json();
}

function showMissing(missing) {
  if (missing.length === 0) {
    status.textContent = "The dataset is complete: the runs can use it.";
    return;
  }
  status.textContent = "The dataset still needs: " + missing.join(", ") + ".";
}

async function record(phrase, button, meta) {
  if (active) {
    active.recorder.stop();
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  const startedAt = performance.now();
  active = { recorder };
  recorder.ondataavailable = (event) => chunks.push(event.data);
  recorder.onstop = async () => {
    const seconds = Math.round((performance.now() - startedAt) / 10) / 100;
    stream.getTracks().forEach((track) => track.stop());
    active = null;
    button.setAttribute("aria-pressed", "false");
    button.textContent = "Record again";
    document.querySelectorAll("li button").forEach((other) => (other.disabled = false));
    const blob = new Blob(chunks, { type: recorder.mimeType });
    const query = new URLSearchParams({ phraseID: phrase.phraseID, speaker, mimeType: recorder.mimeType, seconds: String(seconds), agent: navigator.userAgent });
    try {
      const result = await post("/clips?" + query, blob);
      meta.textContent = "Saved, " + seconds + " s, " + containerOf(recorder.mimeType) + ".";
      meta.className = "meta done";
      if (phrase.latency && (seconds < latencyRange.minSeconds || seconds > latencyRange.maxSeconds)) {
        meta.textContent = seconds + " s: read it again in " + latencyRange.minSeconds + " to " + latencyRange.maxSeconds + " s.";
        meta.className = "meta bad";
      }
      const audio = document.createElement("audio");
      audio.controls = true;
      audio.src = URL.createObjectURL(blob);
      meta.append(" ", audio);
      showMissing(result.missing);
    } catch (error) {
      meta.textContent = "Not saved: " + error.message;
      meta.className = "meta bad";
    }
  };
  recorder.start();
  document.querySelectorAll("li button").forEach((other) => (other.disabled = other !== button));
  button.setAttribute("aria-pressed", "true");
  button.textContent = "Stop";
  meta.textContent = "Recording…";
  meta.className = "meta";
}

document.getElementById("consent").addEventListener("submit", async (event) => {
  event.preventDefault();
  speaker = document.getElementById("speaker").value;
  const language = document.querySelector("input[name=language]:checked").value;
  try {
    const result = await post("/consent?" + new URLSearchParams({ speaker }), "");
    showMissing(result.missing);
  } catch (error) {
    status.textContent = "Refused: " + error.message;
    return;
  }
  document.getElementById("consent").hidden = true;
  document.getElementById("session").hidden = false;
  document.getElementById("browser").textContent = "This browser records " + recordedContainer() + ".";
  const list = document.getElementById("phrases");
  for (const phrase of phrases.filter((candidate) => candidate.language === language)) {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = phrase.text;
    const button = document.createElement("button");
    button.textContent = "Record";
    button.setAttribute("aria-pressed", "false");
    const meta = document.createElement("span");
    meta.className = "meta";
    if (phrase.latency) {
      meta.textContent = "Latency passage: read it in " + latencyRange.minSeconds + " to " + latencyRange.maxSeconds + " s, once in Chrome and once in Safari.";
    }
    button.addEventListener("click", () => record(phrase, button, meta).catch((error) => (status.textContent = "Microphone: " + error.message)));
    item.append(text, button, meta);
    list.append(item);
  }
});
</script>
</html>`;
}
