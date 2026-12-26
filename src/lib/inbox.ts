import { fromBase64, open, seal, toBase64, type DataKey } from "./keys";
import { daysBetweenLocalDates } from "./localDate";
import { horizons, rollHorizons, sortOrderFor, type Horizon, type StoredTask } from "./plannerDocument";

// The inbox: tasks sent by the Telegram bot (see telegram-bot/worker.js).
//
// - Every inbox has a pair of keys. With the public key texts can only be locked, not opened,
//   so the bot can add a task but can read neither the list nor the inbox.
// - The private key is stored locked with the data key, like all other texts.
// - The bot has its own copy of the locking code: the format must stay the same in both places.

const curve = { name: "ECDH", namedCurve: "P-256" } as const;
const publicKeyLength = 65;

export type StoredMailbox = { version: 1; publicKey: string; privateKey: string };

/** What the bot sends. `date` is the day when the due date was chosen; `receipt`: see receipts.ts; `reportKey`: see report.ts. */
export type Letter = { version: 1; title: string; notes: string; horizon: Horizon; date: string; createdAt: string; receipt?: string; reportKey?: string };

export async function createMailbox(uid: string, dataKey: DataKey): Promise<StoredMailbox> {
  const pair = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return {
    version: 1,
    publicKey: toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
    privateKey: await seal(dataKey.key, privateKey, mailboxLabel(uid)),
  };
}

export function isStoredMailbox(value: unknown): value is StoredMailbox {
  const mailbox = value as StoredMailbox | null | undefined;
  return mailbox?.version === 1 && typeof mailbox.publicKey === "string" && typeof mailbox.privateKey === "string";
}

/** The code for the bot's settings. It is not secret: it only allows locking texts for this inbox. */
export function mailboxCode(uid: string, mailbox: StoredMailbox): string {
  return `${uid}.${mailbox.publicKey}`;
}

export type LetterReader = (id: string, sealed: string) => Promise<Letter>;

/** Opens the private key and returns a function that reads letters; it throws if a letter can't be read. */
export async function openMailbox(uid: string, dataKey: DataKey, mailbox: StoredMailbox): Promise<LetterReader> {
  const privateKey = await crypto.subtle.importKey("pkcs8", await open(dataKey.key, mailbox.privateKey, mailboxLabel(uid)), curve, false, ["deriveBits"]);
  const ownPublicKey = fromBase64(mailbox.publicKey);
  return async (id, sealed) => {
    const bytes = fromBase64(sealed);
    const senderPublicKey = bytes.slice(0, publicKeyLength);
    const sender = await crypto.subtle.importKey("raw", senderPublicKey, curve, false, []);
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: sender }, privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const salt = new Uint8Array([...senderPublicKey, ...ownPublicKey]);
    const key = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode("focusflow-inbox") },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );
    const text = new TextDecoder().decode(await open(key, toBase64(bytes.slice(publicKeyLength)), `${uid}/inbox/${id}`));
    return checkLetter(JSON.parse(text));
  };
}

/**
 * Turns a letter into a task of the list. The due date is moved from the day of the letter to the day
 * the list is at (`rolloverDate`), because the letter may have waited for several days.
 * Returns null if the list is still at an earlier day: it has to be moved to today first.
 */
export function taskFromLetter(id: string, letter: Letter, rolloverDate: string | null, tasks: Array<{ sortOrder: number }>): StoredTask | null {
  if (!rolloverDate || daysBetweenLocalDates(letter.date, rolloverDate) < 0) return null;
  const task: StoredTask = {
    id,
    title: letter.title,
    notes: letter.notes,
    status: "planned",
    horizon: letter.horizon,
    list: "personal",
    origin: "family",
    ...(letter.receipt ? { receipt: letter.receipt } : {}),
    ...(letter.reportKey ? { reportKey: letter.reportKey } : {}),
    sortOrder: sortOrderFor(letter.horizon, tasks),
    flagColor: null,
    completedAt: null,
    createdAt: letter.createdAt,
    updatedAt: letter.createdAt,
  };
  const sent = { version: 1 as const, horizonRolloverDate: letter.date, tasks: [task], people: [] };
  return rollHorizons(sent, new Date(`${rolloverDate}T12:00:00`)).document.tasks[0];
}

function checkLetter(value: unknown): Letter {
  const letter = value as Partial<Letter> | null;
  const valid = letter?.version === 1
    && typeof letter.title === "string" && letter.title !== ""
    && typeof letter.notes === "string"
    && horizons.includes(letter.horizon as Horizon)
    && /^\d{4}-\d{2}-\d{2}$/.test(letter.date ?? "")
    && typeof letter.createdAt === "string"
    && (letter.receipt === undefined || typeof letter.receipt === "string")
    && (letter.reportKey === undefined || typeof letter.reportKey === "string");
  if (!valid) throw new Error("The letter has an unexpected format.");
  return letter as Letter;
}

function mailboxLabel(uid: string): string {
  return `${uid}/inbox-key`;
}
