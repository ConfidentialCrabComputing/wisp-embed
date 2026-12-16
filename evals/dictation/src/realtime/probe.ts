import { observe } from "./observedSocket.js";
import type { CloseRecord, Observed } from "./observedSocket.js";
import type { Clock } from "./pcm.js";
import { pacedChunks, pcmBytesPerSecond, pcmChunks } from "./pcm.js";
import { RealtimeError, runSession } from "./protocol.js";
import type { RouterVerification, TinfoilConnection } from "./tinfoil.js";

export type ScenarioOutcome = "expected" | "unexpected" | "observed";

export interface ScenarioResult {
  name: string;
  expectation: string;
  outcome: ScenarioOutcome;
  sessionID: string | null;
  startedAt: string;
  endedAt: string;
  events: Record<string, number>;
  close: CloseRecord | null;
  detail: string;
}

export interface ProbeSettings {
  model: string;
  routerRepo: string;
  chunkMs: number;
  idleBoundMs: number;
  timeoutMs: number;
}

export interface ProbeDependencies {
  connect: (routerRepo: string) => Promise<TinfoilConnection>;
  verifyWithWrongPin: () => Promise<void>;
  classifyError: (error: unknown) => RealtimeError["kind"];
  speech: Buffer;
  clock: Clock;
}

export interface ProbeReport {
  coldVerifyMs: number;
  verification: RouterVerification;
  scenarios: ScenarioResult[];
}

async function sendAudio(session: Observed, pcm: Buffer, settings: ProbeSettings, clock: Clock): Promise<void> {
  for await (const chunk of pacedChunks(pcmChunks(pcm, settings.chunkMs), settings.chunkMs, clock)) {
    session.send({ type: "input_audio_buffer.append", audio: chunk.toString("base64") });
  }
}

function failedSessionID(error: unknown): string | null {
  if (error instanceof RealtimeError) {
    return error.sessionID;
  }
  return null;
}

async function* counted(chunks: AsyncIterable<Buffer>, sent: { chunks: number }): AsyncGenerator<Buffer> {
  for await (const chunk of chunks) {
    sent.chunks += 1;
    yield chunk;
  }
}

async function scenario(name: string, expectation: string, body: () => Promise<Omit<ScenarioResult, "name" | "expectation" | "startedAt" | "endedAt">>): Promise<ScenarioResult> {
  const startedAt = new Date().toISOString();
  let result: Omit<ScenarioResult, "name" | "expectation" | "startedAt" | "endedAt">;
  try {
    result = await body();
  } catch (error) {
    result = { outcome: "unexpected", sessionID: failedSessionID(error), events: {}, close: null, detail: `threw ${String(error)}` };
  }
  return { name, expectation, startedAt, endedAt: new Date().toISOString(), ...result };
}

async function manual(connection: TinfoilConnection, settings: ProbeSettings, clock: Clock, steps: (session: Observed) => Promise<{ outcome: ScenarioOutcome; detail: string }>) {
  const opened = await connection.open();
  const session = observe(opened.socket, clock);
  try {
    if (!(await session.waitFor("session.created", settings.timeoutMs))) {
      return { outcome: "unexpected" as const, sessionID: null, events: session.events, close: session.closeRecord(), detail: "no session.created" };
    }
    session.send({ type: "session.update", model: settings.model });
    const { outcome, detail } = await steps(session);
    return { outcome, sessionID: session.sessionID(), events: session.events, close: session.closeRecord(), detail };
  } finally {
    if (session.closeRecord() === null) {
      session.close();
      await session.waitClose(5000);
    }
  }
}

async function transcribed(connection: TinfoilConnection, dependencies: ProbeDependencies, settings: ProbeSettings, timeoutMs: number, sent = { chunks: 0 }) {
  const opened = await connection.open();
  const result = await runSession(opened.socket, counted(pacedChunks(pcmChunks(dependencies.speech, settings.chunkMs), settings.chunkMs, dependencies.clock), sent), {
    model: settings.model,
    timeoutMs,
    now: dependencies.clock.now,
    startedAt: opened.invokedAt,
    classifyError: dependencies.classifyError,
  });
  return { result, openMs: Math.round((await opened.openedAt) - opened.invokedAt) };
}

/*
 * Runs the connection scenarios of issue 157 phase 0A one after another, on
 * the real router, and reports what each one did. A scenario that throws is
 * recorded as unexpected rather than ending the probe. Billing is not read:
 * each scenario keeps its session ID and UTC start and end so a Tinfoil
 * account owner can match it against Tinfoil's request log.
 */
export async function runProbe(dependencies: ProbeDependencies, settings: ProbeSettings): Promise<ProbeReport> {
  const { clock } = dependencies;
  const startedAt = clock.now();
  const connection = await dependencies.connect(settings.routerRepo);
  const coldVerifyMs = Math.round(clock.now() - startedAt);
  const speechMs = (dependencies.speech.length / pcmBytesPerSecond) * 1000;
  const scenarios: ScenarioResult[] = [];
  try {
    scenarios.push(
      await scenario("success", "transcription.done with non-empty text", async () => {
        const { result, openMs } = await transcribed(connection, dependencies, settings, speechMs + settings.timeoutMs);
        let outcome: ScenarioOutcome = "unexpected";
        if (result.text !== "") {
          outcome = "expected";
        }
        return { outcome, sessionID: result.sessionID, events: { "transcription.done": 1 }, close: null, detail: `"${result.text}", open ${openMs} ms, session.created ${Math.round(result.connectMs)} ms after invocation, end of audio to done ${Math.round(result.endToDoneMs)} ms` };
      }),
    );
    scenarios.push(
      await scenario("reconnect", "a second session on the same verified router works without verifying again", async () => {
        const first = await transcribed(connection, dependencies, settings, speechMs + settings.timeoutMs);
        let second: Awaited<ReturnType<typeof transcribed>>;
        try {
          second = await transcribed(connection, dependencies, settings, speechMs + settings.timeoutMs);
        } catch (error) {
          return { outcome: "unexpected", sessionID: `${first.result.sessionID}, ${failedSessionID(error)}`, events: { "transcription.done": 1 }, close: null, detail: `the second session failed: ${String(error)}` };
        }
        let outcome: ScenarioOutcome = "unexpected";
        if (first.result.text !== "" && second.result.text !== "") {
          outcome = "expected";
        }
        return { outcome, sessionID: `${first.result.sessionID}, ${second.result.sessionID}`, events: { "transcription.done": 2 }, close: null, detail: `open ${first.openMs} ms then ${second.openMs} ms` };
      }),
    );
    scenarios.push(
      await scenario("abortBeforeAudio", "the client closes after starting the session and before any audio", () =>
        manual(connection, settings, clock, async (session) => {
          session.send({ type: "input_audio_buffer.commit" });
          session.close();
          await session.waitClose(5000);
          return { outcome: "observed", detail: "closed by the client before any audio" };
        }),
      ),
    );
    scenarios.push(
      await scenario("abortAfterAudio", "the client closes right after the audio, with no final commit", () =>
        manual(connection, settings, clock, async (session) => {
          session.send({ type: "input_audio_buffer.commit" });
          await sendAudio(session, dependencies.speech, settings, clock);
          session.close();
          await session.waitClose(5000);
          return { outcome: "observed", detail: `closed by the client after ${Math.round(speechMs)} ms of audio` };
        }),
      ),
    );
    scenarios.push(
      await scenario("missingFinal", `the socket stays open after the audio with no final commit, for up to ${settings.idleBoundMs} ms`, () =>
        manual(connection, settings, clock, async (session) => {
          session.send({ type: "input_audio_buffer.commit" });
          await sendAudio(session, dependencies.speech, settings, clock);
          const idleFrom = clock.now();
          const serverClosed = await session.waitClose(settings.idleBoundMs);
          let detail = `the server kept the socket open for ${settings.idleBoundMs} ms after the audio`;
          if (serverClosed) {
            detail = `the server closed the socket ${Math.round(clock.now() - idleFrom)} ms after the audio`;
          }
          if ((session.events["transcription.done"] ?? 0) > 0) {
            detail += "; it sent transcription.done without a final commit";
          }
          return { outcome: "observed", detail };
        }),
      ),
    );
    scenarios.push(
      await scenario("noStartCommit", "audio and a final commit without the starting commit", () =>
        manual(connection, settings, clock, async (session) => {
          await sendAudio(session, dependencies.speech, settings, clock);
          session.send({ type: "input_audio_buffer.commit", final: true });
          const done = await session.waitFor("transcription.done", settings.timeoutMs);
          let detail = `no transcription.done within ${settings.timeoutMs} ms`;
          if (done) {
            detail = "transcription.done arrived";
          }
          return { outcome: "observed", detail: `${detail}; ${session.events["transcription.delta"] ?? 0} deltas` };
        }),
      ),
    );
    scenarios.push(
      await scenario("clientTimeout", "a deadline shorter than the audio ends the session during streaming and closes the socket", async () => {
        const deadlineMs = Math.round(speechMs / 2);
        const sent = { chunks: 0 };
        const total = pcmChunks(dependencies.speech, settings.chunkMs).length;
        try {
          await transcribed(connection, dependencies, settings, deadlineMs, sent);
        } catch (error) {
          if (error instanceof RealtimeError && error.kind === "timeout") {
            let outcome: ScenarioOutcome = "unexpected";
            if (sent.chunks > 0 && sent.chunks < total) {
              outcome = "expected";
            }
            return { outcome, sessionID: error.sessionID, events: {}, close: null, detail: `timed out at ${deadlineMs} ms after ${sent.chunks} of ${total} chunks` };
          }
          throw error;
        }
        return { outcome: "unexpected", sessionID: null, events: {}, close: null, detail: `finished within ${deadlineMs} ms` };
      }),
    );
    scenarios.push(
      await scenario("reverify", "verifying the router again passes every step", async () => {
        const report = await connection.reverify();
        let outcome: ScenarioOutcome = "unexpected";
        if (report.steps.every((step) => step.status === "passed")) {
          outcome = "expected";
        }
        return { outcome, sessionID: null, events: {}, close: null, detail: `${report.host} ${report.configRepo} ${report.codeTag ?? ""} ${report.codeDigest.slice(0, 12)}` };
      }),
    );
    scenarios.push(
      await scenario("policyRefused", "a router whose repository is not the preregistered one is refused inside verification, before any socket", async () => {
        try {
          const refused = await dependencies.connect(`${settings.routerRepo}-not-this-one`);
          await refused.close();
        } catch (error) {
          if (error instanceof RealtimeError && error.kind === "verification") {
            return { outcome: "expected", sessionID: null, events: {}, close: null, detail: error.message.slice(0, 200) };
          }
          throw error;
        }
        return { outcome: "unexpected", sessionID: null, events: {}, close: null, detail: "the wrong repository was accepted" };
      }),
    );
    scenarios.push(
      await scenario("attestationRefused", "pinning the router to a wrong repository fails the SDK's attestation, before any socket", async () => {
        try {
          await dependencies.verifyWithWrongPin();
        } catch (error) {
          if (dependencies.classifyError(error) === "verification") {
            return { outcome: "expected", sessionID: null, events: {}, close: null, detail: String(error).slice(0, 200) };
          }
          throw error;
        }
        return { outcome: "unexpected", sessionID: null, events: {}, close: null, detail: "the wrong pin verified" };
      }),
    );
  } finally {
    await connection.close();
  }
  return { coldVerifyMs, verification: connection.verification, scenarios };
}
