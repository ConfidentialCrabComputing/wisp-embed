export const chunkSamples = 4000;

export function demoPage(token: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Voxtral realtime dictation (local test)</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 44rem; margin: 3rem auto; padding: 0 1rem; color: #1d1d1f; }
  .warning { background: #fff4e5; border: 1px solid #f5a524; border-radius: 8px; padding: 0.75rem 1rem; }
  button { font: inherit; padding: 0.6rem 1.2rem; border-radius: 8px; border: 1px solid #1d1d1f; background: #1d1d1f; color: white; cursor: pointer; }
  button[aria-pressed="true"] { background: #c4314b; border-color: #c4314b; }
  #text { min-height: 4rem; font-size: 1.25rem; border-bottom: 1px solid #ddd; padding: 0.5rem 0; }
  #status { color: #6e6e73; }
</style>
<p class="warning" role="note"><strong>Local test only.</strong> This page bypasses wisp-proxy, the Embed service, billing and the Wisp guarantee. Audio goes from this browser to a Node process on this computer, then to Tinfoil's verified router. Nothing is stored.</p>
<p><button id="record" aria-pressed="false">Start dictating</button></p>
<p id="text" aria-live="polite"></p>
<p id="status">Idle.</p>
<script type="module">
const token = ${JSON.stringify(token)};
const chunkSamples = ${chunkSamples};
const button = document.getElementById("record");
const text = document.getElementById("text");
const status = document.getElementById("status");
const worklet = "registerProcessor('capture', class extends AudioWorkletProcessor { process(inputs) { const channels = inputs[0]; if (channels && channels.length > 0) { const mono = new Float32Array(channels[0].length); for (const channel of channels) { for (let index = 0; index < mono.length; index += 1) { mono[index] += channel[index] / channels.length; } } this.port.postMessage(mono, [mono.buffer]); } return true; } });";
let session = null;

function stopAudio(owner) {
  if (!session || session !== owner) {
    return;
  }
  session.stream.getTracks().forEach((track) => track.stop());
  session.context.close();
  session.flush();
  if (session.socket.readyState === WebSocket.OPEN) {
    session.socket.send(JSON.stringify({ type: "stop" }));
  }
  button.setAttribute("aria-pressed", "false");
  button.textContent = "Start dictating";
  session = null;
}

async function start() {
  text.textContent = "";
  status.textContent = "Opening the microphone…";
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  let context = null;
  try {
    context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule(URL.createObjectURL(new Blob([worklet], { type: "text/javascript" })));
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    context?.close();
    throw error;
  }
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, "capture");
  const socket = new WebSocket("ws://" + location.host + "/ws?token=" + token);
  socket.binaryType = "arraybuffer";
  const pending = new Int16Array(chunkSamples);
  let filled = 0;
  node.port.onmessage = (event) => {
    for (const sample of event.data) {
      pending[filled] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
      filled += 1;
      if (filled === chunkSamples) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(pending.slice().buffer);
        }
        filled = 0;
      }
    }
  };
  let finished = false;
  const finish = () => {
    finished = true;
    button.disabled = false;
  };
  socket.onopen = () => {
    if (session !== current) {
      finish();
      socket.close();
      status.textContent = "Stopped before the connection opened.";
      return;
    }
    socket.send(JSON.stringify({ type: "start" }));
    source.connect(node);
    status.textContent = "Listening at " + context.sampleRate + " Hz. Speak, then stop.";
  };
  socket.onclose = () => {
    if (finished) {
      return;
    }
    finish();
    status.textContent = "The connection closed before the final text.";
    stopAudio(current);
  };
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.type === "delta") {
      text.textContent += message.delta;
    }
    if (message.type === "done") {
      finish();
      stopAudio(current);
      text.textContent = message.text;
      status.textContent = "Final text " + message.endToDoneMs + " ms after you stopped.";
      if (message.firstDeltaMs !== null) {
        status.textContent += " First words " + message.firstDeltaMs + " ms after the audio started.";
      }
      socket.close();
    }
    if (message.type === "error") {
      finish();
      status.textContent = "Failed: " + message.kind + ".";
      stopAudio(current);
      socket.close();
    }
  };
  const flush = () => {
    if (filled > 0 && socket.readyState === WebSocket.OPEN) {
      socket.send(pending.slice(0, filled).buffer);
    }
    filled = 0;
  };
  const current = { stream, context, socket, flush };
  session = current;
  button.setAttribute("aria-pressed", "true");
  button.textContent = "Stop";
  button.disabled = false;
}

button.addEventListener("click", () => {
  button.disabled = true;
  if (session) {
    status.textContent = "Waiting for the final text…";
    stopAudio(session);
    return;
  }
  start().catch((error) => {
    status.textContent = "Could not start: " + error.message;
    button.disabled = false;
  });
});
</script>
</html>
`;
}
