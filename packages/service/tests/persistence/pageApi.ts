export interface StoredKey {
  extractable: boolean | undefined;
  exported: "refused" | "exported";
}

export interface PageApi {
  send: (text: string) => Promise<string>;
  sendAs: (scopeAndText: string) => Promise<string>;
  listAs: (scope: string) => Promise<string[]>;
  slots: () => Promise<string[]>;
  list: () => Promise<string[]>;
  kinds: (conversationID: string) => Promise<string[]>;
  reply: (conversationIDAndText: string) => Promise<string>;
  remove: (conversationID: string) => Promise<void>;
  listFromSecondClient: () => Promise<string[]>;
  storedKey: () => Promise<StoredKey>;
  clearStorage: () => Promise<void>;
  storageReports: () => Promise<number>;
}
