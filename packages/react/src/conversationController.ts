import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient, ClientOptions, SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import type { BusyOutcome, Conversation } from "@usewisp/embed-sdk/conversation";
import type { TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { keptIdentity } from "./messageIdentity.js";
import { statusOf } from "./conversationStatus.js";
import type { ConversationStatus } from "./conversationStatus.js";
import { createDictationBinding } from "./dictationBinding.js";
import type { DictationBinding } from "./dictationBinding.js";
import { describeFailure, isAborted, safely, sendMessage, tokenSourceErrorOf } from "./sendChain.js";
import { closeSession, createSessionLoader, isAbsent, newSession, readyConversation, rememberUpdate } from "./sessionLoader.js";
import { createCapabilityReader } from "./capabilityReader.js";
import { InvalidDocument } from "@usewisp/embed-sdk/messageDocuments";
import { RequestFailed } from "@usewisp/embed-sdk/transport";
import type { SendHost } from "./sendChain.js";
import { createToolRegistry } from "./toolRegistry.js";
import { initialSnapshot } from "./conversationTypes.js";
import type { ConversationCallbacks, ConversationControls, ConversationSnapshot, ResumeOutcome, SendOptions, Session, SessionKind } from "./conversationTypes.js";
import type { ToolRegistry } from "./toolRegistry.js";

export interface ConversationController {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ConversationSnapshot;
  attach: (options: ClientOptions) => () => void;
  setCallbacks: (callbacks: ConversationCallbacks) => void;
  loadCapabilities: () => void;
  tokenSourceFailed: (error: SessionTokenSourceError) => void;
  tokenSourceSucceeded: () => void;
  controls: ConversationControls;
  tools: ToolRegistry;
  dictation: DictationBinding;
}

/*
 * The framework-free state behind a ConversationProvider: one client at a
 * time (replaced when the provider remounts it), at most one session, and
 * the messages, reply and status shown for it. Every asynchronous step checks
 * it still belongs to the current client and session before it changes
 * anything.
 */
export function createConversationController(): ConversationController {
  const listeners = new Set<() => void>();
  const tools = createToolRegistry();
  const dictation = createDictationBinding();
  let callbacks: ConversationCallbacks = {};
  let client: AssistantClient | undefined;
  let attached: (client: AssistantClient) => void = () => undefined;
  let whenAttached = new Promise<AssistantClient>((resolve) => {
    attached = resolve;
  });
  let session: Session | undefined;
  let loading = false;
  let resuming: Promise<ResumeOutcome> | undefined;
  let resumes = 0;
  let cancelResume: () => void = () => undefined;
  let resumedOn: number | undefined;
  let sessionFailure: string | undefined;
  let operationFailure: string | undefined;
  let attachment = 0;
  let snapshot = initialSnapshot;
  let shown: ConversationStatus = "disconnected";
  let sends = 0;
  let keys = 0;
  let running = 0;
  let operations = 0;
  let waitingSends = 0;
  const reportedSources = new WeakSet<SessionTokenSourceError>();
  let sourceFailure: string | undefined;
  const notifyError = (message: string, context?: unknown) => {
    show({});
    const source = tokenSourceErrorOf(context);
    if (source && reportedSources.has(source)) {
      return;
    }
    safely(() => callbacks.onError?.(message, context));
  };
  const setSessionError = (message: string, context?: unknown) => {
    sessionFailure = message;
    notifyError(message, context);
  };
  const host: SendHost = {
    snapshot: () => snapshot,
    attachment: () => attachment,
    current: (candidate, from) => candidate === session && from === attachment,
    localKey: () => `local:${(keys += 1)}`,
    beginSend: () => (sends += 1),
    newest: (send) => send !== 0 && send === sends,
    running: (change) => {
      running += change;
      if (running === 0) {
        show({ isReplying: false, reply: "" });
        return;
      }
      show({ isReplying: true });
    },
    beginOperation: () => {
      operations += 1;
      return operations;
    },
    show: (change) => show(change),
    sessionSucceeded: (mark) => {
      capabilities.read();
      sessionFailure = undefined;
      if (mark === operations) {
        operationFailure = undefined;
      }
      show({});
    },
    setSessionError,
    notifyError,
    message: (payload) => safely(() => callbacks.onMessage?.(payload)),
  };
  const show = (change: Partial<ConversationSnapshot>) => {
    let messages = snapshot.messages;
    if (change.messages) {
      messages = keptIdentity(snapshot.messages, change.messages);
    }
    let tokenSourceFailure: string | undefined;
    if (operationFailure !== undefined && operationFailure === sourceFailure) {
      tokenSourceFailure = operationFailure;
    }
    const status = statusOf({ client: client?.getStatus(), session: session !== undefined, loading: loading || resuming !== undefined, failure: sessionFailure ?? operationFailure, tokenSourceFailure });
    const next = { ...snapshot, ...change, messages, status: status.status, message: status.message, retryAt: status.retryAt, limitScope: status.limitScope };
    const changed = Object.keys(next).some((key) => next[key as keyof ConversationSnapshot] !== snapshot[key as keyof ConversationSnapshot]);
    if (!changed) {
      return;
    }
    snapshot = next;
    if (shown !== status.status) {
      shown = status.status;
      safely(() => callbacks.onStatusChange?.({ status: status.status }));
    }
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const loader = createSessionLoader({
    current: (target, on) => target === session && on === client,
    messages: () => snapshot.messages,
    show: (change) => show(change),
    setLoading: (value) => {
      loading = value;
      show({});
    },
    loaded: () => {
      sessionFailure = undefined;
    },
    failed: (error) => setSessionError(describeFailure(error), error),
    running: (change) => host.running(change),
  });
  const ended = (stopping?: Promise<unknown>) => {
    resumes += 1;
    resuming = undefined;
    cancelResume();
    const closing = session;
    if (stopping) {
      void stopping.then(() => closeSession(closing));
    } else {
      closeSession(closing);
    }
    session = undefined;
    loading = false;
    running = 0;
    sessionFailure = undefined;
  };
  const activeConversation = async (): Promise<{ target: Session; conversation: Conversation }> => {
    const target = session;
    if (!target) {
      throw new Error("Start a session first");
    }
    return readyConversation(target, () => target === session);
  };
  const attachedClient = async (): Promise<{ on: AssistantClient; from: number }> => {
    for (;;) {
      await Promise.resolve();
      if (client) {
        return { on: client, from: attachment };
      }
      if (attachment > 0) {
        throw new RequestFailed("aborted");
      }
      await whenAttached;
    }
  };
  const guarded = async <T>(work: (on: AssistantClient) => Promise<T>, within?: Session, internal = false, wanted: () => boolean = () => true): Promise<T> => {
    operations += Number(!internal);
    const mine = operations;
    const { on, from } = await attachedClient();
    const latest = () => mine === operations && from === attachment && (within === undefined || within === session) && wanted();
    try {
      const result = await work(on);
      capabilities.read();
      if (latest()) {
        operationFailure = undefined;
        show({});
      }
      return result;
    } catch (error) {
      if (error instanceof InvalidDocument) {
        throw error;
      }
      if (latest() && !isAborted(error)) {
        operationFailure = describeFailure(error);
      }
      if (from === attachment && (within === undefined || within === session) && wanted() && !isAborted(error)) {
        notifyError(describeFailure(error), error);
      }
      throw error;
    }
  };
  const capabilities = createCapabilityReader({
    client: () => client,
    read: (on) => guarded(() => on.capabilities(), undefined, true),
    show: (value) => show({ capabilities: value }),
  });
  let leaving: Promise<unknown> | undefined;
  const stopRunning = (cancelRunning: boolean | undefined): Promise<unknown> | undefined => {
    if (!cancelRunning || !session?.conversation || (running === 0 && !loading)) {
      return undefined;
    }
    const stopping = session.conversation.stop(session.runningMessageID).catch(() => undefined);
    const barrier = Promise.all([leaving, stopping]);
    leaving = barrier;
    void barrier.then(() => {
      if (leaving === barrier) {
        leaving = undefined;
      }
    });
    return stopping;
  };
  const resumeLatest = async (mark: number): Promise<ResumeOutcome> => {
    const cancelled = new Promise<never>((_resolve, reject) => {
      cancelResume = () => reject(new RequestFailed("aborted"));
    });
    cancelled.catch(() => undefined);
    try {
      while (mark === resumes) {
        let listedOn: AssistantClient | undefined;
        try {
          const page = await Promise.race([
            guarded(
              (on) => {
                if (mark !== resumes) {
                  throw new RequestFailed("aborted");
                }
                listedOn = on;
                return on.listConversations();
              },
              undefined,
              false,
              () => mark === resumes,
            ),
            cancelled,
          ]);
          if (mark === resumes && listedOn === client) {
            resumedOn = attachment;
            const latest = page.conversations[0];
            if (!latest) {
              return "empty";
            }
            controls.startSession({ conversationID: latest.conversationID });
            return "resumed";
          }
        } catch (error) {
          if (!client || listedOn === undefined || listedOn === client || mark !== resumes) {
            throw error;
          }
        }
      }
      throw new RequestFailed("aborted");
    } finally {
      if (mark === resumes) {
        resuming = undefined;
        show({ isInitializing: false });
      }
    }
  };
  const afterResume = async (pending: Promise<ResumeOutcome>) => {
    const mark = resumes;
    let outcome: ResumeOutcome | undefined;
    try {
      outcome = await pending;
    } catch (error) {
      if (!session) {
        throw error;
      }
    }
    if (!session && outcome === "empty" && mark === resumes) {
      controls.startSession();
    }
  };
  const busy = () => {
    if (resuming !== undefined) {
      return true;
    }
    if (!session) {
      return false;
    }
    return waitingSends > 0 || loading || session.sendsInFlight > 0 || session.unsettledSend === sends;
  };
  const deliver = async (text: string, options: SendOptions): Promise<TurnOutcome> => {
    if (!session && resuming) {
      waitingSends += 1;
      try {
        await afterResume(resuming);
      } finally {
        waitingSends -= 1;
      }
      if (!session) {
        throw new RequestFailed("aborted");
      }
    }
    const sending = session;
    let counted = false;
    if (sending) {
      sending.sendsInFlight += 1;
      counted = true;
    }
    const settled = () => {
      if (sending && counted) {
        counted = false;
        sending.sendsInFlight -= 1;
      }
    };
    try {
      const { target, conversation } = await activeConversation();
      return await sendMessage(host, target, conversation, text, options.images ?? [], options.documents ?? [], settled);
    } finally {
      settled();
    }
  };
  const controls: ConversationControls = {
    startSession: (options = {}) => {
      ended(stopRunning(options.cancelRunning));
      let conversationID: string = crypto.randomUUID();
      let kind: SessionKind = "started";
      if (options.conversationID !== undefined) {
        conversationID = options.conversationID.toLowerCase();
        kind = "reopened";
      }
      const next = newSession(conversationID, kind);
      next.barrier = leaving;
      session = next;
      loading = kind !== "started";
      show({ conversationID, messages: [], reply: "", isReplying: false, isInitializing: false });
      if (client && session === next) {
        loader.openOn(client, next);
      }
      return conversationID;
    },
    endSession: (options = {}) => {
      ended(stopRunning(options.cancelRunning));
      resumedOn = undefined;
      show({ conversationID: undefined, messages: [], reply: "", isReplying: false, isInitializing: false });
    },
    resumeLatestConversation: () => {
      if (session) {
        return Promise.resolve("resumed");
      }
      if (!resuming && resumedOn === attachment) {
        return Promise.resolve("empty");
      }
      const pending = resuming ?? resumeLatest(resumes);
      resuming = pending;
      show({ isInitializing: true });
      return pending;
    },
    stop: async () => {
      if (!session?.conversation) {
        return "idle";
      }
      return session.conversation.stop(session.runningMessageID);
    },
    sendUserMessage: (text, options = {}) => deliver(text, options),
    trySendUserMessage: (text, options = {}) => {
      if (busy()) {
        const refused: BusyOutcome = { status: "busy" };
        return Promise.resolve(refused);
      }
      return deliver(text, options);
    },
    prepareDocument: async (file, name) => {
      const { target, conversation } = await activeConversation();
      return guarded(() => conversation.prepareDocument(file, name, target.abort.signal), target);
    },
    removeDocument: async (document) => {
      const { target, conversation } = await activeConversation();
      await guarded(async () => {
        try {
          await conversation.removeDocument(document, target.abort.signal);
        } catch (error) {
          if (!(error instanceof RequestFailed && error.code === "documentNotFound")) {
            throw error;
          }
        }
      }, target);
    },
    sendContextualUpdate: async (text) => {
      const { target, conversation } = await activeConversation();
      await guarded(() => conversation.addContextualUpdate(text, target.abort.signal), target);
      rememberUpdate(target, text);
    },
    listConversations: (options) => guarded((on) => on.listConversations(options)),
    deleteConversation: async (conversationID) => {
      const target = session;
      const from = attachment;
      const bound = () => target === session && from === attachment;
      const active = target?.conversationID === conversationID.toLowerCase();
      if (active && (target?.kind === "started" || (target?.kind === "creating" && target.conversation && (await isAbsent(target, target.conversation))))) {
        if (!bound()) {
          throw new RequestFailed("aborted");
        }
        target?.conversation?.abandon();
        controls.endSession();
        return;
      }
      if (!bound()) {
        throw new RequestFailed("aborted");
      }
      await guarded((on) => on.deleteConversation(conversationID), target);
      if (active && bound()) {
        controls.endSession();
      }
    },
    readImage: async (sequence, position) => {
      const { target, conversation } = await activeConversation();
      return guarded(() => conversation.readImage(sequence, position, target.abort.signal), target);
    },
    getID: () => session?.conversationID ?? "",
    startSideConversation: async (options = {}) => {
      for (;;) {
        const { on, from } = await attachedClient();
        if (from === attachment) {
          return on.startConversation({ contextualUpdates: options.contextualUpdates });
        }
      }
    },
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    setCallbacks: (next) => {
      callbacks = next;
    },
    loadCapabilities: capabilities.want,
    attach: (options) => {
      const next = createAssistantClient(options);
      client = next;
      attachment += 1;
      running = 0;
      capabilities.forget();
      loading = session !== undefined && session.kind !== "started";
      if (session) {
        session.unsettledSend = undefined;
      }
      show({ capabilities: undefined, isReplying: false, reply: "" });
      tools.attach(next);
      dictation.attach(next);
      const unsubscribe = next.subscribeStatus(() => {
        show({});
        if (next.getStatus().state === "ok") {
          capabilities.read();
        }
      });
      if (session) {
        loader.openOn(next, session);
      }
      attached(next);
      capabilities.read();
      return () => {
        unsubscribe();
        if (client === next) {
          attachment += 1;
          client = undefined;
          tools.detach();
          dictation.detach();
          whenAttached = new Promise<AssistantClient>((resolve) => {
            attached = resolve;
          });
          session?.markReady();
        }
        next.close();
      };
    },
    tokenSourceFailed: (error) => {
      reportedSources.add(error);
      operations += 1;
      operationFailure = error.kind;
      sourceFailure = error.kind;
      controls.endSession();
      dictation.cancel();
      safely(() => callbacks.onError?.(error.kind, error));
    },
    tokenSourceSucceeded: () => {
      if (sourceFailure === undefined) {
        return;
      }
      if (operationFailure === sourceFailure) {
        operationFailure = undefined;
      }
      sourceFailure = undefined;
      show({});
    },
    controls,
    tools,
    dictation,
  };
}
