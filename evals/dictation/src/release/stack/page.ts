import { createAssistantClient } from "../../../../../packages/sdk/src/client.js";
import { handshakePath, tunnelPathPrefix } from "../../../../../packages/protocol/src/channelConstants.js";
import type { SessionToken } from "../../../../../packages/protocol/src/sessionToken.js";

export interface PageRun {
  serviceURL: string;
  assistantID: string;
  endUserID: string;
  language: string;
  roomBytes: number;
  speakMs: number;
  resultWaitMs: number;
}

export interface PageMark {
  at: number;
  what: string;
  detail?: string;
}

export interface PageOutcome {
  marks: PageMark[];
  partialChanges: number;
  partialBytes: number;
  lastPartialAt: number | null;
  result: unknown;
  finalState: string;
}

declare global {
  interface Window {
    mintToken: (endUserID: string) => Promise<SessionToken>;
    runDictation: (run: PageRun) => Promise<PageOutcome>;
  }
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/*
 * Runs one dictation through the real SDK, as a page would: start with the
 * language and the room, speak for speakMs from the moment capture starts
 * (or until the SDK stops by itself), then stop and wait for the result. It
 * marks every state change, the acceptance (partial text appearing), each
 * outer request the SDK sends, and the result, on the page's clock.
 */
window.runDictation = async (run: PageRun): Promise<PageOutcome> => {
  const marks: PageMark[] = [];
  const mark = (what: string, detail?: string) => marks.push({ at: performance.now(), what, detail });
  const tracked: typeof fetch = (input, init) => {
    let route = "other";
    if (String(input).includes(tunnelPathPrefix)) {
      route = "tunnel";
    }
    if (String(input).endsWith(handshakePath)) {
      route = "handshake";
    }
    mark("request", route);
    return fetch(input, init);
  };
  const client = createAssistantClient({ serviceURL: run.serviceURL, assistantID: run.assistantID, getSessionToken: () => window.mintToken(run.endUserID), fetch: tracked, verification: "off" });
  const dictation = client.dictation;
  let last = dictation.getSnapshot();
  let partialChanges = 0;
  let partialBytes = 0;
  let lastPartialAt: number | null = null;
  dictation.subscribe(() => {
    const next = dictation.getSnapshot();
    if (next.state !== last.state) {
      mark("state", next.state);
    }
    if (next.partialText !== undefined && last.partialText === undefined) {
      mark("accepted");
    }
    if (next.partialText !== undefined && next.partialText !== last.partialText) {
      partialChanges += 1;
      partialBytes = new TextEncoder().encode(next.partialText).length;
      lastPartialAt = performance.now();
    }
    last = next;
  });
  mark("start");
  await dictation.start({ language: run.language, roomBytes: run.roomBytes });
  const capturing = performance.now();
  while (dictation.getSnapshot().state === "recording" && performance.now() - capturing < run.speakMs) {
    await wait(100);
  }
  if (dictation.getSnapshot().state === "recording") {
    mark("stop");
    dictation.stop();
  }
  const stopped = performance.now();
  while (dictation.getSnapshot().state !== "idle" && performance.now() - stopped < run.resultWaitMs) {
    await wait(100);
  }
  const snapshot = dictation.getSnapshot();
  mark("end", snapshot.state);
  if (snapshot.state !== "idle") {
    dictation.cancel();
  }
  client.close();
  return { marks, partialChanges, partialBytes, lastPartialAt, result: snapshot.result, finalState: snapshot.state };
};
