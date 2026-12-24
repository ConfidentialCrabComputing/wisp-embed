const { document, setInterval, clearInterval } = globalThis;
const stepCount = 16;
const lookAhead = 0.12;
let context;
let timer;
let nextTime = 0;
let step = 0;

function envelope(time, level, length) {
  const gain = context.createGain();
  gain.gain.setValueAtTime(level, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + length);
  gain.connect(context.destination);
  return gain;
}

function tone(time, from, to, length, level, type) {
  const oscillator = context.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, time);
  oscillator.frequency.exponentialRampToValueAtTime(to, time + length);
  oscillator.connect(envelope(time, level, length));
  oscillator.start(time);
  oscillator.stop(time + length);
}

function noise(time, frequency, length, level) {
  const buffer = context.createBuffer(1, context.sampleRate * length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  samples.forEach((_sample, index) => {
    samples[index] = Math.random() * 2 - 1;
  });
  const source = context.createBufferSource();
  source.buffer = buffer;
  const filter = context.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = frequency;
  source.connect(filter).connect(envelope(time, level, length));
  source.start(time);
}

const bassNotes = [55, 55, 65.4, 49];
const voices = [
  (time) => tone(time, 150, 42, 0.28, 0.8, "sine"),
  (time) => noise(time, 1400, 0.16, 0.35),
  (time) => noise(time, 7500, 0.05, 0.16),
  (time, at) => tone(time, bassNotes[Math.floor(at / 4)], bassNotes[Math.floor(at / 4)], 0.22, 0.28, "triangle"),
];

function mark(at) {
  document.querySelectorAll("[data-step]").forEach((pad) => pad.classList.toggle("now", Number(pad.dataset.step) === at));
}

function schedule() {
  const tempo = Number(document.querySelector("[data-speed]").value);
  while (nextTime < context.currentTime + lookAhead) {
    document.querySelectorAll(`[data-step="${step}"][aria-pressed="true"]`).forEach((pad) => voices[Number(pad.dataset.track)](nextTime, step));
    mark(step);
    nextTime += 60 / tempo / 4;
    step = (step + 1) % stepCount;
  }
}

function toggle(button) {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
    mark(-1);
    button.textContent = "Play";
    return;
  }
  context ??= new globalThis.AudioContext();
  void context.resume();
  step = 0;
  nextTime = context.currentTime + 0.05;
  timer = setInterval(schedule, 25);
  button.textContent = "Stop";
}

document.addEventListener("click", (event) => {
  const pad = event.target.closest("[data-step]");
  if (pad) {
    pad.setAttribute("aria-pressed", String(pad.getAttribute("aria-pressed") !== "true"));
  }
  const play = event.target.closest("[data-play]");
  if (play) {
    toggle(play);
  }
});
document.addEventListener("input", (event) => {
  if (event.target.matches("[data-speed]")) {
    document.querySelector("[data-tempo]").textContent = event.target.value;
  }
  if (event.target.matches("[type=search]")) {
    const words = event.target.value.toLowerCase();
    document.querySelectorAll(".articles li").forEach((item) => {
      item.hidden = !item.textContent.toLowerCase().includes(words);
    });
  }
});
document.addEventListener("submit", (event) => event.preventDefault());
