import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { DictationState } from "@usewisp/embed-sdk/dictation";
import type { TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { homeURL } from "../site.js";
import { RobotPiece, ThingPiece } from "./pieces.js";
import { giveRobotFunctions } from "./robotHandlers.js";
import handlersSource from "./robotHandlers.ts?raw";
import { robotToolDefinitions, robotToolNames } from "./robotTools.js";
import { levels, look, parseLevel, toggleWall } from "./world.js";
import type { Thing, World } from "./world.js";

interface LogEntry {
  id: number;
  name: string;
  args: string;
  status: "running" | "ok" | "failed";
  result: string;
}

const switchedOff = "This function is switched off: the page refuses to run it for the robot.";
const stepMs = 150;
// Every call stays on screen at least this long, so an instant one (pickUp, use) is still seen.
const beatMs = 600;
// The service allows 8 rounds of calls for one message; the page then sends the goal again, at most this many times.
const maxRounds = 8;
const maxParts = 3;

const micLabels: Record<DictationState, string> = { idle: "Say the goal", starting: "Opening the microphone", recording: "Stop and send", transcribing: "Transcribing" };

// The shown source, coloured: split with one capturing group, so every odd part is a comment, a string or a keyword.
const sourceParts = handlersSource.split(/(\/\/.*|"[^"\n]*"|\b(?:import|from|type|export|function|void)\b)/).map((part, index) => {
  if (index % 2 === 0) {
    return part;
  }
  const kind = { "/": "comment", '"': "string" }[part[0] ?? ""] ?? "keyword";
  return (
    <span key={index} className={kind}>
      {part}
    </span>
  );
});

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function spoken(outcome: TurnOutcome): string {
  if (outcome.status === "completed") {
    return outcome.text;
  }
  if (outcome.status === "limit") {
    return `The brain is over its limit (${outcome.scope}) until ${outcome.retryAt}.`;
  }
  if (outcome.reason === "aborted") {
    return "Stopped.";
  }
  return outcome.partialText ?? `The brain did not finish: ${outcome.reason}.`;
}

function classes(...names: (string | false | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

function Board({ world, thinking, onCell }: { world: World; thinking: boolean; onCell: (x: number, y: number) => void }) {
  const place = (x: number, y: number): CSSProperties => ({ width: `${100 / world.width}%`, height: `${100 / world.height}%`, transform: `translate(${x * 100}%, ${y * 100}%)` });
  const placeOf = (thing: Thing) => {
    if (thing.carried) {
      return place(world.robot.x, world.robot.y);
    }
    return place(thing.x, thing.y);
  };
  return (
    <div className={classes("board", world.complete && "complete")} style={{ aspectRatio: `${world.width} / ${world.height}` }}>
      <div className="tiles" style={{ gridTemplateColumns: `repeat(${world.width}, 1fr)` }}>
        {world.walls.flatMap((row, y) => row.map((wall, x) => <button type="button" key={`${x},${y}`} className={classes("tile", wall && "wall")} onClick={() => onCell(x, y)} aria-label={`cell ${x},${y}`} />))}
      </div>
      {world.things.map((thing) => (
        <span key={thing.name} className={classes("piece", thing.kind, thing.color, thing.open && "open", thing.carried && "carried")} style={placeOf(thing)} title={thing.name}>
          <ThingPiece kind={thing.kind} />
        </span>
      ))}
      <span className={classes("piece", "robot", thinking && "thinking")} style={place(world.robot.x, world.robot.y)} title="robot">
        <RobotPiece />
      </span>
    </div>
  );
}

export function RobotPage({ client }: { client: AssistantClient }) {
  const [levelIndex, setLevelIndex] = useState(0);
  const [boardKey, setBoardKey] = useState(0);
  const world = useRef<World>(parseLevel(levels[0].rows));
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [goal, setGoal] = useState<string>(levels[0].goal);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(robotToolNames.map((name) => [name, true])));
  const enabledNow = useRef(enabled);
  enabledNow.current = enabled;
  const [speech, setSpeech] = useState("");
  const [running, setRunning] = useState<AbortController>();
  const [channel, setChannel] = useState<string>(client.status);
  const dictation = useSyncExternalStore(client.dictation.subscribe, client.dictation.getSnapshot);
  const logEnd = useRef<HTMLLIElement>(null);

  useEffect(() => client.subscribeStatus(() => setChannel(client.status)), [client]);
  // Braces matter: scrollIntoView returns a Promise in new browsers, and an effect may return only a clean-up.
  useEffect(() => {
    void logEnd.current?.scrollIntoView({ block: "nearest" });
  }, [log.length, running]);

  // The SDK starts up to five calls of one round at once, so the page runs them
  // one after another, in the order the brain gave. The page logs each call and refuses a switched-off one.
  useEffect(() => {
    let nextID = 0;
    let queue: Promise<unknown> = Promise.resolve();
    const step = async () => {
      redraw();
      await sleep(stepMs);
    };
    const give = (name: string, action: (args: Record<string, unknown>) => unknown) => {
      client.registerTool(name, (args) => {
        const call = queue.then(async () => {
          nextID += 1;
          const id = nextID;
          const settle = (status: LogEntry["status"], result: string) => {
            setLog((entries) =>
              entries.map((entry) => {
                if (entry.id !== id) {
                  return entry;
                }
                return { ...entry, status, result };
              }),
            );
            redraw();
          };
          setLog((entries) => [...entries, { id, name, args: JSON.stringify(args).replace(/^\{\}$/, ""), status: "running", result: "" }]);
          try {
            if (!enabledNow.current[name]) {
              throw new Error(switchedOff);
            }
            const started = performance.now();
            const result = (await action(args)) as { result: string };
            await sleep(Math.max(0, beatMs - (performance.now() - started)));
            settle("ok", result.result);
            return result;
          } catch (error) {
            await sleep(beatMs / 2);
            settle("failed", messageOf(error));
            throw error;
          }
        });
        queue = call.catch(() => undefined);
        return call;
      });
    };
    giveRobotFunctions(give, () => world.current, step);
    return () => robotToolNames.forEach((name) => client.unregisterTool(name));
  }, [client]);

  const load = (index: number) => {
    running?.abort();
    const level = levels[index] ?? levels[0];
    world.current = parseLevel(level.rows);
    setLevelIndex(index);
    setBoardKey((key) => key + 1);
    setGoal(level.goal);
    setLog([]);
    setSpeech("");
  };

  // One message to the brain: the goal, which functions the page will run, and
  // the room as it is now. A new Conversation each time, so nothing else is needed.
  const send = async (text: string, signal: AbortSignal) => {
    const given = robotToolNames.filter((name) => enabledNow.current[name]);
    const refused = robotToolNames.filter((name) => !enabledNow.current[name]);
    const message = [
      `Goal: ${text}`,
      `Functions the page runs for you now: ${given.join(", ") || "none"}.`,
      `Switched off, the page refuses them, never call them: ${refused.join(", ") || "none"}.`,
      `The room now:\n${JSON.stringify(look(world.current))}`,
    ].join("\n\n");
    let rounds = 0;
    const outcome = await client.startConversation().sendMessage(message, {
      signal,
      onEvent: (event) => {
        if (event.kind === "tool.results") {
          rounds += 1;
        }
      },
    });
    return { outcome, cutShort: outcome.status === "completed" && rounds >= maxRounds && !world.current.complete };
  };

  const run = async (text: string) => {
    const controller = new AbortController();
    setRunning(controller);
    setSpeech("");
    try {
      for (let part = 1; ; part += 1) {
        const { outcome, cutShort } = await send(text, controller.signal);
        if (!cutShort) {
          setSpeech(spoken(outcome));
          break;
        }
        if (part >= maxParts || controller.signal.aborted) {
          setSpeech(`I stopped after ${maxParts * maxRounds} rounds of calls without reaching the goal. Give it again and I go on from here.`);
          break;
        }
        setSpeech(`Still on it: part ${part + 1} of ${maxParts}.`);
      }
    } catch (error) {
      setSpeech(`The page could not reach the brain: ${messageOf(error)}`);
    } finally {
      setRunning(undefined);
      redraw();
    }
  };
  const runNow = useRef(run);
  runNow.current = run;

  // A dictated goal goes straight to the brain.
  const heard = useRef(dictation.result);
  useEffect(() => {
    const result = dictation.result;
    if (!result || result === heard.current) {
      return;
    }
    heard.current = result;
    if (result.kind === "text") {
      setGoal(result.text);
      void runNow.current(result.text);
    } else {
      setSpeech(`Dictation did not work: ${result.reason}.`);
    }
  }, [dictation.result]);

  const toggleMic = () => {
    if (dictation.state === "recording") {
      client.dictation.stop();
    } else if (dictation.state === "idle") {
      void client.dictation.start();
    }
  };

  const onCell = (x: number, y: number) => {
    if (!running) {
      toggleWall(world.current, { x, y });
      redraw();
    }
  };

  const thinking = running !== undefined && !log.some((entry) => entry.status === "running");
  const failures = log.filter((entry) => entry.status === "failed").length;
  const active = log.find((entry) => entry.status === "running");
  let working = "";
  if (active) {
    working = `The robot acts: the page runs ${active.name}(${active.args})`;
  } else if (thinking) {
    working = "The brain in the enclave chooses the next call";
  }

  return (
    <main className="robotPage">
      <header className="masthead">
        <p className="eyebrow">
          <a href={homeURL}>← Wisp Embed demos</a>
        </p>
        <h1>The robot and its functions</h1>
        <p className="lede">
          This page has six ordinary functions and no AI code. The brain runs inside a Wisp enclave and can only ask the page to call them. The page decides which ones it runs: switch one off and the brain has to find
          another way.
        </p>
        <p className={classes("channel", channel)}>
          <span className="dot" />
          encrypted channel to the enclave: {channel}
        </p>
      </header>

      <section className="stage">
        <nav className="levels" aria-label="Levels">
          {levels.map((level, index) => (
            <button type="button" key={level.title} aria-current={index === levelIndex} onClick={() => load(index)}>
              <span>{index + 1}</span>
              {level.title}
            </button>
          ))}
        </nav>
        <Board key={boardKey} world={world.current} thinking={thinking} onCell={onCell} />
        <p className="hint">Click a floor cell to build a wall, a wall to remove it. The brain has never seen your room.</p>
        {world.current.complete && <p className="banner">Level complete</p>}
        {working && (
          <p className="working" role="status">
            <span className="pulse" />
            {working}
            <span className="dots" />
          </p>
        )}
        {speech && <p className="speech">{speech}</p>}
        <form
          className="goal"
          onSubmit={(event) => {
            event.preventDefault();
            void run(goal);
          }}
        >
          <input value={goal} onChange={(event) => setGoal(event.target.value)} aria-label="Goal for the robot" maxLength={300} placeholder="Tell the robot what to do" />
          <button
            type="button"
            className={classes("mic", dictation.state)}
            style={{ "--level": dictation.level } as CSSProperties}
            onClick={toggleMic}
            disabled={running !== undefined || dictation.state === "starting" || dictation.state === "transcribing"}
            aria-label={micLabels[dictation.state]}
            title={micLabels[dictation.state]}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="2" width="6" height="13" rx="3" />
              <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3" />
            </svg>
          </button>
          {!running && (
            <button type="submit" className="primary" disabled={goal.trim() === ""}>
              Give the goal
            </button>
          )}
          {running && (
            <button type="button" className="primary" onClick={() => running.abort()}>
              Stop
            </button>
          )}
          <button type="button" onClick={() => load(levelIndex)}>
            Reset
          </button>
        </form>
      </section>

      <aside className="wire">
        <h2>Functions the page runs</h2>
        <ul className="functions">
          {robotToolDefinitions.map((tool) => (
            <li key={tool.name}>
              <label title={tool.description}>
                <input type="checkbox" role="switch" checked={enabled[tool.name] ?? false} onChange={(event) => setEnabled({ ...enabled, [tool.name]: event.target.checked })} />
                <code>{tool.name}</code>
              </label>
            </li>
          ))}
        </ul>
        <h2>
          Calls from the brain
          <span className="count">
            {log.length} calls · {failures} refused or failed
          </span>
        </h2>
        <ol className="log">
          {log.length === 0 && <li className="empty">Nothing yet. Give the robot a goal.</li>}
          {log.map((entry) => (
            <li key={entry.id} className={entry.status}>
              <code>
                <b>{entry.name}</b>({entry.args})
              </code>
              <small>{entry.result || "running…"}</small>
            </li>
          ))}
          {thinking && (
            <li className="waiting">
              <small>
                the brain is thinking
                <span className="dots" />
              </small>
            </li>
          )}
          <li ref={logEnd} className="end" aria-hidden="true" />
        </ol>
      </aside>

      <section className="source">
        <div>
          <h2>What the developer wrote</h2>
          <p>This is the page&apos;s real source, shown as it is. Each function also has a one-paragraph description in the Wisp Console, which is how the brain knows what it does.</p>
          <ul>
            <li>No model, no prompt logic and no AI key in the page.</li>
            <li>Wisp gets no access to the page&apos;s systems: the functions run here, in the browser.</li>
            <li>Goals, the room and every result travel encrypted, straight into the enclave.</li>
          </ul>
        </div>
        <pre>
          <code>{sourceParts}</code>
        </pre>
      </section>
    </main>
  );
}
