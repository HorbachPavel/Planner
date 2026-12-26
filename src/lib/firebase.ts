import { getApps, initializeApp } from "firebase/app";
import { browserLocalPersistence, getAuth, indexedDBLocalPersistence, initializeAuth, signOut, type Auth } from "firebase/auth";
import {
  clearIndexedDbPersistence,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  runTransaction,
  setDoc,
  terminate,
  writeBatch,
  type DocumentData,
  type DocumentSnapshot,
  type Firestore,
} from "firebase/firestore";
import { expiredBackups, type BackupInfo } from "./backupPlan";
import { forgetDeviceKey } from "./deviceKey";
import { createDocumentCipher } from "./encryptedDocument";
import { localDateKey } from "./localDate";
import { createMailbox, isStoredMailbox, mailboxCode, openMailbox, taskFromLetter, type LetterReader } from "./inbox";
import { isStoredKeys, type DataKey, type StoredKeys } from "./keys";
import type { ItemChange, PlannerChanges } from "./plannerChanges";
import type { PlannerDocument, StoredTask } from "./plannerDocument";
import { hasWaitingReceipt, isClaimed, type ReceiptStore } from "./receipts";
import type { PlannerStore, RemoteSnapshot } from "./plannerSync";

// These values are not secret. The data is protected by the rules in firestore.rules.
const firebaseConfig = {
  apiKey: "AIzaSyAvvsfezTUq81i_a42aI8AyYtu_vcUO6V8",
  authDomain: "focusflow-717b1.firebaseapp.com",
  projectId: "focusflow-717b1",
  storageBucket: "focusflow-717b1.firebasestorage.app",
  messagingSenderId: "984239010807",
  appId: "1:984239010807:web:386379357b30c482e6b4f2",
};

const inboxRetryMs = 15000;

let services: { auth: Auth; db: Firestore } | null = null;

/** Started on first use, because the page is also built on a computer without a browser. */
export function firebase(): { auth: Auth; db: Firestore } {
  if (services) return services;
  const existing = getApps()[0];
  if (existing) {
    services = { auth: getAuth(existing), db: getFirestore(existing) };
  } else {
    const app = initializeApp(firebaseConfig);
    services = {
      auth: initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] }),
      // Keeps a copy of the list and unsent changes on the device.
      db: initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }),
    };
  }
  return services;
}

/** The key on this device does not belong to the stored list. */
export class WrongKeyError extends Error {
  constructor() {
    super("This list needs to be unlocked again.");
    this.name = "WrongKeyError";
  }
}

/** Reads the locked keys from the server; null if this user has none yet. */
export async function readKeys(uid: string): Promise<StoredKeys | null> {
  const snapshot = await getDocFromServer(doc(firebase().db, "users", uid));
  return keysOf(snapshot.data());
}

/** Saves the keys of a new user. Returns false if another device was faster. */
export function createStoredKeys(uid: string, keys: StoredKeys): Promise<boolean> {
  const { db } = firebase();
  const reference = doc(db, "users", uid);
  return runTransaction(db, async (transaction) => {
    const current = await transaction.get(reference);
    if (keysOf(current.data())) return false;
    transaction.set(reference, { version: 1, keys }, { merge: true });
    return true;
  });
}

/** Changes how the same data key is locked (after a password reset, or for a new recovery code). */
export function updateStoredKeys(uid: string, dataKey: DataKey, change: (keys: StoredKeys) => Promise<StoredKeys>): Promise<void> {
  const { db } = firebase();
  const reference = doc(db, "users", uid);
  return runTransaction(db, async (transaction) => {
    const keys = keysOf((await transaction.get(reference)).data());
    if (!keys || keys.id !== dataKey.id) throw new WrongKeyError();
    transaction.set(reference, { keys: await change(keys) }, { merge: true });
  });
}

/** Never mistakes a list without usable keys for a new user: its texts would become unreadable. */
function keysOf(data: DocumentData | undefined): StoredKeys | null {
  if (isStoredKeys(data?.keys)) return data.keys;
  if (data?.keys || data?.tasks || data?.people) throw new Error("The stored list has an unexpected format.");
  return null;
}

export function userStore(uid: string, dataKey: DataKey, onWrongKey: () => void): PlannerStore {
  const reference = doc(firebase().db, "users", uid);
  const cipher = createDocumentCipher(uid, dataKey);
  // Decrypting and encrypting take a moment; the queues keep everything in the original order.
  let reading: Promise<unknown> = Promise.resolve();
  let writing: Promise<unknown> = Promise.resolve();

  function read(snapshot: DocumentSnapshot): Promise<RemoteSnapshot> {
    const result = reading.then(async () => {
      const { fromCache, hasPendingWrites } = snapshot.metadata;
      const data = snapshot.data();
      if (data && data.keys?.id !== dataKey.id) {
        // An incomplete copy on the device proves nothing: wait for the server.
        if (fromCache) return { document: null, fromCache, hasPendingWrites };
        onWrongKey();
        throw new WrongKeyError();
      }
      return { document: data ? await cipher.decrypt(data) : null, fromCache, hasPendingWrites };
    });
    reading = result.catch(() => undefined);
    return result;
  }

  return {
    subscribe: (onNext, onError) => {
      const stop = onSnapshot(
        reference,
        { includeMetadataChanges: true },
        (snapshot) => {
          read(snapshot).then(onNext, (error: unknown) => {
            stop();
            onError(error);
          });
        },
        onError,
      );
      return stop;
    },
    fetch: async () => {
      const snapshot = await getDocFromServer(reference);
      // The first time the list is seen on the server each day, keep a copy of it.
      if (!snapshot.metadata.hasPendingWrites && !backupIndexOf(snapshot.data())[localDateKey()]) {
        saveBackup(uid, snapshot.data(), localDateKey()).catch(() => undefined);
      }
      return read(snapshot);
    },
    write: async (changes) => {
      const encrypted = writing.then(() => cipher.encrypt(changes));
      writing = encrypted.catch(() => undefined);
      await setDoc(reference, encodeChanges(await encrypted), { merge: true });
    },
  };
}

// Daily copies: users/{uid}/backups/{date}. A copy is the stored list as it is, so its texts stay encrypted.
// The main list keeps a short index of the copies ("backupIndex"), so they can be listed without reading them.

export type BackupEntry = BackupInfo & { id: string };

function backupIndexOf(data: DocumentData | undefined): Record<string, BackupInfo> {
  return (data?.backupIndex ?? {}) as Record<string, BackupInfo>;
}

async function saveBackup(uid: string, data: DocumentData | undefined, id: string): Promise<void> {
  if (!data || !isStoredKeys(data.keys)) return;
  const { db } = firebase();
  const reference = doc(db, "users", uid);
  const tasks = (data.tasks ?? {}) as Record<string, unknown>;
  const people = (data.people ?? {}) as Record<string, unknown>;
  const info: BackupInfo = { createdAt: new Date().toISOString(), tasks: Object.keys(tasks).length, people: Object.keys(people).length };
  const index = { ...backupIndexOf(data), [id]: info };
  const expired = expiredBackups(Object.keys(index));
  const batch = writeBatch(db);
  batch.set(doc(reference, "backups", id), { ...info, list: { version: 1, horizonRolloverDate: data.horizonRolloverDate ?? null, tasks, people } });
  for (const old of expired) batch.delete(doc(reference, "backups", old));
  batch.set(reference, { backupIndex: { [id]: info, ...Object.fromEntries(expired.map((old) => [old, deleteField()])) } }, { merge: true });
  await batch.commit();
}

export function backupStore(uid: string, dataKey: DataKey) {
  const { db } = firebase();
  const reference = doc(db, "users", uid);
  const cipher = createDocumentCipher(uid, dataKey);
  return {
    /** Newest first. */
    async list(): Promise<BackupEntry[]> {
      const index = backupIndexOf((await getDocFromServer(reference)).data());
      return Object.entries(index).map(([id, info]) => ({ id, ...info })).sort((a, b) => b.id.localeCompare(a.id));
    },
    async read(id: string): Promise<PlannerDocument> {
      const snapshot = await getDocFromServer(doc(reference, "backups", id));
      if (!snapshot.exists()) throw new Error("This copy no longer exists.");
      return cipher.decrypt(snapshot.data().list);
    },
    /** Keeps the list as it is now, before a copy replaces it. */
    async saveCurrent(): Promise<void> {
      await saveBackup(uid, (await getDocFromServer(reference)).data(), `${localDateKey()}-before-restore`);
    },
  };
}

// Inbox: users/{uid}/inbox/{id}. The Telegram bot puts locked tasks there; the app moves them into the list.

export function inboxStore(uid: string, dataKey: DataKey) {
  const { db } = firebase();
  const reference = doc(db, "users", uid);
  const cipher = createDocumentCipher(uid, dataKey);

  /** Returns false if the letter has to wait until the list is moved to today. */
  function moveToList(id: string, readLetter: LetterReader): Promise<boolean> {
    const letterReference = doc(reference, "inbox", id);
    // In one step, so a letter is neither lost nor added twice when two devices are open.
    return runTransaction(db, async (transaction) => {
      const letter = (await transaction.get(letterReference)).data();
      const list = (await transaction.get(reference)).data();
      if (!letter) return true; // another device was faster
      if (list?.keys?.id !== dataKey.id) return false;
      const tasks = (list.tasks ?? {}) as Record<string, { id?: string; sortOrder?: number }>;
      if (!tasks[id]?.id) {
        const known = Object.values(tasks).map((task) => ({ sortOrder: task.sortOrder ?? 0 }));
        const task = taskFromLetter(id, await readLetter(id, letter.data), list.horizonRolloverDate ?? null, known);
        if (!task) return false;
        transaction.set(reference, encodeChanges(await cipher.encrypt({ tasks: { [id]: task } })), { merge: true });
      }
      transaction.delete(letterReference);
      return true;
    });
  }

  return {
    /** Turns the inbox on if needed, and returns the code for the bot's settings. */
    code(): Promise<string> {
      return runTransaction(db, async (transaction) => {
        const list = (await transaction.get(reference)).data();
        if (list?.keys?.id !== dataKey.id) throw new WrongKeyError();
        if (isStoredMailbox(list.inbox)) return mailboxCode(uid, list.inbox);
        if (list.inbox) throw new Error("The inbox has an unexpected format.");
        const mailbox = await createMailbox(uid, dataKey);
        transaction.set(reference, { inbox: mailbox }, { merge: true });
        return mailboxCode(uid, mailbox);
      });
    },
    /** Moves new letters into the list while the app is open. Does nothing if the inbox is not turned on. */
    subscribe(onProblem: (message: string) => void): () => void {
      let list: DocumentData | undefined;
      let readLetter: LetterReader | null = null;
      let letters: string[] = [];
      const unreadable = new Set<string>();
      let stopLetters: (() => void) | null = null;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let running = false;
      let again = false;
      let stopped = false;

      function report(message: string) {
        if (!stopped) onProblem(message);
      }

      function listen() {
        stopLetters = onSnapshot(
          collection(reference, "inbox"),
          { includeMetadataChanges: true },
          (snapshot) => {
            if (snapshot.metadata.fromCache) return;
            letters = snapshot.docs.map((item) => item.id);
            if (!letters.some((id) => unreadable.has(id))) report("");
            void run();
          },
          () => {
            // The subscription has ended; it starts again with the next change of the list.
            stopLetters = null;
            report("Couldn’t check the Telegram inbox. The Firestore rules may need an update.");
          },
        );
      }

      async function step() {
        if (!readLetter) {
          if (list?.keys?.id !== dataKey.id || !isStoredMailbox(list?.inbox)) return;
          readLetter = await openMailbox(uid, dataKey, list.inbox);
        }
        if (stopped) return;
        if (!stopLetters) listen();
        for (const id of letters) {
          if (stopped) return;
          if (unreadable.has(id)) continue;
          try {
            if (await moveToList(id, readLetter)) letters = letters.filter((item) => item !== id);
          } catch (error) {
            // Errors of the storage have a code and may pass; a letter that can't be read stays where it is.
            if (typeof (error as { code?: unknown } | null)?.code === "string") throw error;
            unreadable.add(id);
            report("A task from Telegram can’t be read. Check MAILBOX_CODE in the bot’s settings.");
          }
        }
      }

      async function run() {
        if (running) {
          again = true;
          return;
        }
        running = true;
        try {
          do {
            again = false;
            await step();
          } while (again && !stopped);
        } catch {
          if (retryTimer === null && !stopped) {
            retryTimer = setTimeout(() => {
              retryTimer = null;
              void run();
            }, inboxRetryMs);
          }
        } finally {
          running = false;
        }
      }

      const stopList = onSnapshot(
        reference,
        { includeMetadataChanges: true },
        (snapshot) => {
          if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
          list = snapshot.data();
          void run();
        },
        () => undefined, // the list itself reports this problem
      );
      return () => {
        stopped = true;
        stopList();
        stopLetters?.();
        if (retryTimer !== null) clearTimeout(retryTimer);
      };
    },
  };
}

/** Messages about done tasks for the bot: which device sends them, and which are already sent. */
export function receiptStore(uid: string): ReceiptStore {
  const { db } = firebase();
  const reference = doc(db, "users", uid);

  function change(id: string, fields: (task: DocumentData) => Partial<StoredTask> | null): Promise<boolean> {
    return runTransaction(db, async (transaction) => {
      const task = (await transaction.get(reference)).data()?.tasks?.[id] as DocumentData | undefined;
      const next = task?.id ? fields(task) : null;
      if (!next) return false;
      transaction.set(reference, encodeChanges({ tasks: { [id]: next } }), { merge: true });
      return true;
    });
  }

  return {
    claim: (id) => change(id, (task) => (
      hasWaitingReceipt(task) && !isClaimed(task, Date.now()) ? { receiptClaimedAt: new Date().toISOString() } : null
    )),
    clear: async (id) => {
      await change(id, () => ({ receipt: "" }));
    },
  };
}

/** Saves the report for the Telegram bot (see report.ts): users/{uid}/report/family. */
export function writeReport(uid: string, sealed: string | null): Promise<void> {
  const reference = doc(firebase().db, "users", uid, "report", "family");
  return sealed ? setDoc(reference, { data: sealed }) : deleteDoc(reference);
}

function encodeChanges(changes: PlannerChanges): Record<string, unknown> {
  return {
    version: 1,
    ...(changes.horizonRolloverDate ? { horizonRolloverDate: changes.horizonRolloverDate } : {}),
    // Careful: an empty group here would erase the whole group in the storage.
    ...(changes.tasks ? { tasks: encodeItems(changes.tasks) } : {}),
    ...(changes.people ? { people: encodeItems(changes.people) } : {}),
  };
}

function encodeItems<T>(items: Record<string, ItemChange<T>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(items).map(([id, change]) => [id, change ?? deleteField()]));
}

/** Signs out and removes the key and the copy of the list from this device. */
export async function signOutAndClear(): Promise<void> {
  const { auth, db } = firebase();
  if (auth.currentUser) await forgetDeviceKey(auth.currentUser.uid);
  await signOut(auth);
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch {
    // Not possible while FocusFlow is open in another tab.
  }
  window.location.reload();
}
