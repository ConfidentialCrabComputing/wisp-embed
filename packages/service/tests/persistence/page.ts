import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { PageApi, StoredKey } from "./pageApi.js";

const query = new URLSearchParams(location.search);
let reports = 0;
const options = {
  serviceURL: query.get("service") ?? "",
  assistantID: query.get("assistant") ?? "",
  verification: "off" as const,
  onBrowserKeyStorageUnavailable: () => {
    reports += 1;
  },
};
let client: AssistantClient | undefined;
const scopedClients = new Map<string, AssistantClient>();

function shared(): AssistantClient {
  client ??= createAssistantClient(options);
  return client;
}

function scoped(scope: string): AssistantClient {
  let found = scopedClients.get(scope);
  if (!found) {
    found = createAssistantClient({ ...options, browserKeyScope: scope });
    scopedClients.set(scope, found);
  }
  return found;
}

async function started(from: AssistantClient, text: string): Promise<string> {
  const conversation = from.startConversation();
  const outcome = await conversation.sendMessage(text);
  if (outcome.status !== "completed") {
    throw new Error(`The Turn ended ${outcome.status}`);
  }
  return conversation.conversationID;
}

async function listed(from: AssistantClient): Promise<string[]> {
  return (await from.listConversations()).conversations.map((conversation) => conversation.conversationID).sort();
}

function readAll<T>(read: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("wisp-embed");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const reading = read(opening.result.transaction("browserKeys", "readonly").objectStore("browserKeys"));
      reading.onerror = () => reject(reading.error);
      reading.onsuccess = () => {
        opening.result.close();
        resolve(reading.result);
      };
    };
  });
}

const api: PageApi = {
  send: (text) => started(shared(), text),
  sendAs: (scopeAndText) => {
    const [scope = "", ...words] = scopeAndText.split(" ");
    return started(scoped(scope), words.join(" "));
  },
  list: () => listed(shared()),
  listAs: (scope) => listed(scoped(scope)),
  slots: async () => (await readAll((store) => store.getAllKeys())).map(String),
  kinds: async (conversationID) => (await shared().openConversation(conversationID).read()).entries.map((entry) => entry.kind),
  reply: async (conversationIDAndText) => {
    const [conversationID = "", ...words] = conversationIDAndText.split(" ");
    const outcome = await shared().openConversation(conversationID).sendMessage(words.join(" "));
    return outcome.status;
  },
  remove: (conversationID) => shared().deleteConversation(conversationID),
  listFromSecondClient: async () => {
    const second = createAssistantClient(options);
    try {
      return await listed(second);
    } finally {
      second.close();
    }
  },
  storedKey: async (): Promise<StoredKey> => {
    const record = (await readAll((store) => store.getAll()))[0] as CryptoKeyPair | undefined;
    let exported: StoredKey["exported"] = "exported";
    try {
      await crypto.subtle.exportKey("pkcs8", record?.privateKey as CryptoKey);
    } catch {
      exported = "refused";
    }
    return { extractable: record?.privateKey.extractable, exported };
  },
  clearStorage: () =>
    new Promise((resolve, reject) => {
      client?.close();
      client = undefined;
      const deleting = indexedDB.deleteDatabase("wisp-embed");
      deleting.onsuccess = () => resolve();
      deleting.onerror = () => reject(deleting.error);
    }),
  storageReports: async () => reports,
};

Object.assign(window, { wisp: api });
