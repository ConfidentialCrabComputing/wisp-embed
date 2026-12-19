export interface BrowserKeyStore {
  read: (slot: string) => Promise<CryptoKeyPair | undefined>;
  keepFirst: (slot: string, pair: CryptoKeyPair) => Promise<CryptoKeyPair>;
}

const databaseName = "wisp-embed";
const storeName = "browserKeys";
const answerWaitMs = 5000;
const noAnswer = "IndexedDB did not answer";
const unavailable = () => Promise.reject(new Error("IndexedDB is unavailable"));
const unavailableKeyStore: BrowserKeyStore = { read: unavailable, keepFirst: unavailable };
let pageStore: BrowserKeyStore | undefined;

interface Deadline {
  passed: boolean;
  transaction?: IDBTransaction;
}

export function createMemoryKeyStore(): BrowserKeyStore {
  const pairs = new Map<string, CryptoKeyPair>();
  return {
    read: async (slot) => pairs.get(slot),
    keepFirst: async (slot, pair) => {
      const kept = pairs.get(slot) ?? pair;
      pairs.set(slot, kept);
      return kept;
    },
  };
}

function isSigningKey(key: unknown, type: KeyType, usage: KeyUsage, extractable: boolean): key is CryptoKey {
  if (!(key instanceof CryptoKey) || key.type !== type || key.extractable !== extractable || key.usages.join() !== usage) {
    return false;
  }
  const algorithm = key.algorithm as EcKeyAlgorithm;
  return algorithm.name === "ECDSA" && algorithm.namedCurve === "P-256";
}

function usablePair(record: unknown): CryptoKeyPair | undefined {
  if (typeof record !== "object" || record === null) {
    return undefined;
  }
  const { publicKey, privateKey } = record as Partial<Record<keyof CryptoKeyPair, unknown>>;
  if (!isSigningKey(publicKey, "public", "verify", true) || !isSigningKey(privateKey, "private", "sign", false)) {
    return undefined;
  }
  return { publicKey, privateKey };
}

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openDatabase(version?: number): Promise<IDBDatabase> {
  const request = indexedDB.open(databaseName, version);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(storeName)) {
      request.result.createObjectStore(storeName);
    }
  };
  return settled(request).then((connection) => {
    if (connection.objectStoreNames.contains(storeName)) {
      return connection;
    }
    connection.close();
    return openDatabase(connection.version + 1);
  });
}

function abortUnlessEnding(transaction: IDBTransaction | undefined): void {
  try {
    transaction?.abort();
  } catch {
    return;
  }
}

/*
 * Runs one store call within answerWaitMs. When the wait passes, the call
 * fails, a transaction it began is aborted unless it is already committing,
 * a transaction it has not begun never begins, and a late result is ignored.
 */
function withinWait<T>(work: (deadline: Deadline) => Promise<T>): Promise<T> {
  const deadline: Deadline = { passed: false };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      deadline.passed = true;
      abortUnlessEnding(deadline.transaction);
      reject(new Error(noAnswer));
    }, answerWaitMs);
    void work(deadline).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function begin(deadline: Deadline, connection: IDBDatabase, mode: IDBTransactionMode): IDBTransaction {
  if (deadline.passed) {
    throw new Error(noAnswer);
  }
  deadline.transaction = connection.transaction(storeName, mode, { durability: "strict" });
  return deadline.transaction;
}

/*
 * The Browser Keys of this page's origin, in IndexedDB, which keeps a
 * non-extractable CryptoKey as it is. keepFirst reads and writes in one
 * readwrite transaction; such transactions on one store run one at a time
 * across the tabs of an origin, so tabs that race on a first visit all keep
 * the first key stored. A record that is not a usable key is replaced; a
 * usable one never is. A kept key is flushed to disk before keepFirst ends,
 * since it is the only way back to the history. Opening IndexedDB or
 * running a transaction can wait for ever, so each call has answerWaitMs
 * to end.
 */
export function createIndexedDBKeyStore(): BrowserKeyStore {
  let database: Promise<IDBDatabase> | undefined;
  const forget = () => {
    database = undefined;
  };
  const opened = () => {
    if (!database) {
      database = openDatabase().then((connection) => {
        connection.onclose = forget;
        connection.onversionchange = () => {
          connection.close();
          forget();
        };
        return connection;
      });
      void database.catch(forget);
    }
    return database;
  };
  return {
    read: (slot) =>
      withinWait(async (deadline) => {
        const transaction = begin(deadline, await opened(), "readonly");
        return usablePair(await settled(transaction.objectStore(storeName).get(slot)));
      }),
    keepFirst: (slot, pair) =>
      withinWait(async (deadline) => {
        const transaction = begin(deadline, await opened(), "readwrite");
        const completed = new Promise<void>((resolve, reject) => {
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
        });
        const store = transaction.objectStore(storeName);
        const reading = store.get(slot);
        let kept = pair;
        reading.onsuccess = () => {
          const stored = usablePair(reading.result);
          if (stored) {
            kept = stored;
            return;
          }
          store.put(pair, slot);
        };
        await completed;
        return kept;
      }),
  };
}

function hasIndexedDB(): boolean {
  try {
    return typeof indexedDB !== "undefined";
  } catch {
    return false;
  }
}

function pageKeyStore(): BrowserKeyStore {
  if (!hasIndexedDB()) {
    return unavailableKeyStore;
  }
  return createIndexedDBKeyStore();
}

export function defaultKeyStore(): BrowserKeyStore {
  pageStore ??= pageKeyStore();
  return pageStore;
}
