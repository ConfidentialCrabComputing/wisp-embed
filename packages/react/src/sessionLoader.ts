import { maxContextualUpdatesPerRequest } from "@usewisp/embed-protocol/contextualUpdate";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { shownWith } from "./conversationStore.js";
import type { Message } from "./conversationStore.js";
import type { ConversationSnapshot, Session, SessionKind } from "./conversationTypes.js";
import { isAborted } from "./sendChain.js";
import { isMissing, isRetryable, maxBackoffMs, pause, pollMs } from "./retries.js";

export interface LoaderHost {
  current: (target: Session, on: AssistantClient) => boolean;
  messages: () => readonly Message[];
  show: (change: Partial<ConversationSnapshot>) => void;
  setLoading: (value: boolean) => void;
  loaded: () => void;
  failed: (error: unknown) => void;
  running: (change: number) => void;
}

function waitAgain(target: Session): void {
  target.markReady();
  target.ready = new Promise<void>((resolve) => {
    target.markReady = resolve;
  });
}

export async function isAbsent(target: Session, conversation: Conversation): Promise<boolean> {
  await conversation.creationSettled();
  try {
    await conversation.readHistory(target.abort.signal, { observeStatus: false });
    return false;
  } catch (error) {
    if (isAborted(error)) {
      throw error;
    }
    return isMissing(error);
  }
}

export function rememberUpdate(target: Session, text: string): void {
  if (target.kind === "started" || target.kind === "creating") {
    target.updates = [...target.updates, text].slice(-maxContextualUpdatesPerRequest);
  }
}

export function closeSession(target: Session | undefined): void {
  target?.abort.abort();
  if (target?.kind === "started" || target?.kind === "creating") {
    target.conversation?.abandon();
  }
  target?.markReady();
}

export async function readyConversation(target: Session, current: () => boolean): Promise<{ target: Session; conversation: Conversation }> {
  await target.barrier;
  for (;;) {
    const ready = target.ready;
    await ready;
    if (!current() || !target.conversation) {
      throw new Error("The session ended");
    }
    if (ready === target.ready) {
      return { target, conversation: target.conversation };
    }
  }
}

export function newSession(conversationID: string, kind: SessionKind): Session {
  const target: Session = { conversationID, kind, abort: new AbortController(), ready: Promise.resolve(), markReady: () => undefined, aliases: new Map(), pending: new Set(), revision: 0, sendsInFlight: 0, chains: [], updates: [] };
  waitAgain(target);
  return target;
}

/*
 * Opens a session on a client. A started Conversation claims its creation;
 * one whose creating Turn may have reached the service is read first and
 * claims creation again only if it is not stored; a reopened one loads its
 * history, closing a round left outstanding, and follows a Turn running
 * elsewhere until it ends. Sends wait for each opening.
 */
/*
 * Opens a session on a client, keeping its sends waiting until it is ready.
 * A started Conversation claims its creation; one whose creating Turn may
 * have reached the service is read first, again after a passing failure,
 * and claims creation again only if it is not stored; a reopened one, and a
 * stored one moved to a new client, read their history again after a
 * passing failure, closing a round left outstanding. A Turn found running
 * elsewhere is followed until it ends before the session is ready; a read
 * that cannot succeed ends the following with the session's error.
 */
export function createSessionLoader(host: LoaderHost): { openOn: (on: AssistantClient, target: Session) => void } {
  const follow = async (target: Session, on: AssistantClient, conversation: Conversation, first: ConversationRecord) => {
    host.running(1);
    let record = first;
    let waitMs = pollMs;
    const revision = target.revision;
    try {
      while (record.runningMessageID !== null && host.current(target, on)) {
        target.runningMessageID = record.runningMessageID;
        await pause(waitMs, target.abort.signal);
        if (!host.current(target, on)) {
          return;
        }
        try {
          record = await conversation.readHistory(target.abort.signal);
          waitMs = pollMs;
        } catch (error) {
          if (!host.current(target, on) || isAborted(error)) {
            return;
          }
          if (!isRetryable(error)) {
            host.failed(error);
            return;
          }
          waitMs = Math.min(waitMs * 2, maxBackoffMs);
        }
      }
      if (host.current(target, on) && revision === target.revision) {
        host.show({ messages: shownWith(record, target, host) });
      }
    } finally {
      target.runningMessageID = undefined;
      if (host.current(target, on)) {
        host.running(-1);
      }
    }
  };
  const shown = async (target: Session, on: AssistantClient, conversation: Conversation, record: ConversationRecord) => {
    host.show({ messages: shownWith(record, target, host) });
    if (record.runningMessageID !== null) {
      await follow(target, on, conversation, record);
    }
  };
  const refresh = async (target: Session, on: AssistantClient, conversation: Conversation) => {
    await target.barrier;
    const revision = target.revision;
    let waitMs = pollMs;
    while (host.current(target, on)) {
      try {
        const record = await conversation.read(target.abort.signal);
        if (host.current(target, on)) {
          target.kind = "stored";
        }
        if (host.current(target, on) && revision === target.revision) {
          host.loaded();
          await shown(target, on, conversation, record);
        }
        return;
      } catch (error) {
        if (!host.current(target, on) || isAborted(error)) {
          return;
        }
        if (!isRetryable(error)) {
          host.failed(error);
          return;
        }
      }
      await pause(waitMs, target.abort.signal);
      waitMs = Math.min(waitMs * 2, maxBackoffMs);
    }
  };
  const probe = async (target: Session, on: AssistantClient, conversation: Conversation) => {
    let waitMs = pollMs;
    while (host.current(target, on)) {
      try {
        const record = await conversation.readHistory(target.abort.signal, { observeStatus: false });
        if (host.current(target, on)) {
          target.kind = "stored";
          target.updates = [];
          host.loaded();
          await shown(target, on, conversation, record);
        }
        return;
      } catch (error) {
        if (!host.current(target, on) || isAborted(error)) {
          return;
        }
        if (isMissing(error)) {
          target.kind = "started";
          target.chains = [];
          host.show({ messages: host.messages().filter((message) => target.pending.has(message.key)) });
          return;
        }
        if (!isRetryable(error)) {
          host.failed(error);
          return;
        }
      }
      await pause(waitMs, target.abort.signal);
      waitMs = Math.min(waitMs * 2, maxBackoffMs);
    }
  };
  const opened = async (target: Session, on: AssistantClient, opening: Promise<void>) => {
    try {
      await opening;
    } finally {
      if (host.current(target, on)) {
        host.setLoading(false);
        target.markReady();
      }
    }
  };
  const openOn = (on: AssistantClient, target: Session) => {
    waitAgain(target);
    if (target.kind === "started" || target.kind === "creating") {
      target.conversation = on.startConversation({ conversationID: target.conversationID, contextualUpdates: target.updates });
    } else {
      target.conversation = on.openConversation(target.conversationID);
    }
    if (target.kind === "creating") {
      void opened(target, on, probe(target, on, target.conversation));
      return;
    }
    if (target.kind === "reopened" || target.kind === "stored") {
      void opened(target, on, refresh(target, on, target.conversation));
      return;
    }
    target.markReady();
  };
  return { openOn };
}
