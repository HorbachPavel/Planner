import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMailbox, mailboxCode, openMailbox, taskFromLetter } from "../src/lib/inbox";
import { createKeys } from "../src/lib/keys";
import { horizons } from "../src/lib/plannerDocument";
import worker from "./worker.js";

const uid = "pavel";
const wife = 111;
const owner = 222;

let env;
let readLetter;
let calls;
let firestoreStatus;
let telegramStatus;

beforeEach(async () => {
  const { dataKey } = await createKeys("correct horse battery");
  const mailbox = await createMailbox(uid, dataKey);
  readLetter = await openMailbox(uid, dataKey, mailbox);
  env = {
    BOT_TOKEN: "token", FIREBASE_EMAIL: "bot@example.com", FIREBASE_PASSWORD: "password",
    MAILBOX_CODE: mailboxCode(uid, mailbox), FAMILY_IDS: `${wife}, 333`, OWNER_ID: String(owner),
  };
  calls = [];
  firestoreStatus = 200;
  telegramStatus = 200;
  vi.stubGlobal("fetch", async (url, options) => {
    const address = new URL(url);
    calls.push({ address, method: address.pathname.split("/").pop(), body: JSON.parse(options.body) });
    if (address.hostname.startsWith("identitytoolkit")) return Response.json({ idToken: "id-token", expiresIn: "3600" });
    if (address.hostname.startsWith("firestore")) return Response.json({}, { status: firestoreStatus });
    return Response.json({ ok: telegramStatus === 200 }, { status: telegramStatus });
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Connects the bot and returns a function that sends updates the way Telegram does. */
async function connect() {
  const response = await worker.fetch(new Request("https://bot.example/setup"), env);
  expect(await response.text()).toContain("Всё готово");
  const { url, secret_token } = calls.find((call) => call.method === "setWebhook").body;
  calls = [];
  return (update, secret = secret_token) => worker.fetch(new Request(url, {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret }, body: JSON.stringify(update),
  }), env);
}

function message(text, from = wife) {
  return { message: { message_id: 5, text, from: { id: from, first_name: "Anna" }, chat: { id: from, type: "private" } } };
}

function choice(data, text = "Купить лампочки\nЦоколь E27", from = wife) {
  const chat = { id: from, type: "private" };
  return { callback_query: {
    id: "q", data, from: { id: from, first_name: "Anna" },
    message: { message_id: 6, chat, ...(text ? { reply_to_message: { message_id: 5, chat, text } } : {}) },
  } };
}

const saved = () => calls.filter((call) => call.address.hostname.startsWith("firestore"));

describe("telegram bot", () => {
  it("asks for the due date", async () => {
    const send = await connect();
    await send(message("Купить лампочки"));
    expect(calls).toHaveLength(1);
    expect(calls[0].body.reply_parameters).toEqual({ message_id: 5 });
    expect(calls[0].body.reply_markup.inline_keyboard.flat().map((item) => item.callback_data)).toEqual([
      "today", "tomorrow", "this_week", "next_week", "later", "overdue", "print", "cancel",
    ]);
  });

  it("saves a locked task that the app can open, and tells the owner", async () => {
    const send = await connect();
    await send(choice("tomorrow"));
    const [request] = saved();
    expect(request.address.pathname).toContain(`/users/${uid}/inbox`);
    expect(JSON.stringify(request.body)).not.toContain("лампочки");
    const id = request.address.searchParams.get("documentId");
    const letter = await readLetter(id, request.body.fields.data.stringValue);
    expect(letter).toMatchObject({ title: "Купить лампочки", notes: "Цоколь E27", horizon: "tomorrow" });
    const notice = calls.find((call) => call.method === "sendMessage");
    expect(notice.body.chat_id).toBe(String(owner));
    expect(notice.body.text).toContain("Купить лампочки");
    await expect(readLetter("other", request.body.fields.data.stringValue)).rejects.toThrow();
  });

  it("uses the same id when a button is pressed twice", async () => {
    const send = await connect();
    await send(choice("today"));
    firestoreStatus = 409;
    await send(choice("today"));
    const ids = saved().map((call) => call.address.searchParams.get("documentId"));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("does not say “added” when saving failed", async () => {
    const send = await connect();
    firestoreStatus = 403;
    await send(choice("today"));
    expect(calls.some((call) => ["editMessageText", "sendMessage"].includes(call.method))).toBe(false);
    expect(calls.find((call) => call.method === "answerCallbackQuery").body.show_alert).toBe(true);
  });

  it("saves nothing after “cancel” or when the text is gone", async () => {
    const send = await connect();
    await send(choice("cancel"));
    await send(choice("today", ""));
    expect(saved()).toHaveLength(0);
  });

  it("asks to send the task again when a button of an older version is pressed", async () => {
    const send = await connect();
    await send(choice("week"));
    expect(saved()).toHaveLength(0);
    expect(calls.find((call) => call.method === "editMessageText").body.text).toContain("ещё раз");
  });

  it("ignores strangers and requests that are not from Telegram", async () => {
    const send = await connect();
    await send(message("Привет", 999));
    await send(choice("today", "Text", 999));
    expect((await send(message("Text"), "wrong")).status).toBe(403);
    expect(calls).toHaveLength(0);
    await send(message("/start", 999));
    expect(calls[0].body.text).toContain("999");
  });

  describe("when a task is done", () => {
    const finish = (ticket) => worker.fetch(new Request("https://bot.example/done", { method: "POST", body: ticket }), env);

    async function ticketFromLetter() {
      const send = await connect();
      await send(choice("today"));
      const [request] = saved();
      const letter = await readLetter(request.address.searchParams.get("documentId"), request.body.fields.data.stringValue);
      expect(taskFromLetter("a", letter, letter.date, []).receipt).toBe(letter.receipt);
      const [address, ticket] = letter.receipt.split("#");
      expect(address).toBe("https://bot.example/done");
      calls = [];
      return ticket;
    }

    it("answers the original message", async () => {
      const response = await finish(await ticketFromLetter());
      expect(response.status).toBe(200);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toMatchObject({ chat_id: wife, text: "Сделано ✅", reply_parameters: { message_id: 5 } });
    });

    it("refuses changed tickets and people who are no longer in the settings", async () => {
      const ticket = await ticketFromLetter();
      expect((await finish(ticket.replace(".5.", ".6."))).status).toBe(403);
      expect((await finish("")).status).toBe(403);
      env.FAMILY_IDS = "333";
      expect((await finish(ticket)).status).toBe(403);
      expect(calls).toHaveLength(0);
    });

    it("tells the app whether to try again", async () => {
      const ticket = await ticketFromLetter();
      telegramStatus = 400;
      expect((await finish(ticket)).status).toBe(410);
      telegramStatus = 500;
      expect((await finish(ticket)).status).toBe(502);
    });
  });

  it("names the settings that are missing", async () => {
    const response = await worker.fetch(new Request("https://bot.example/setup"), { ...env, OWNER_ID: "" });
    expect(await response.text()).toContain("OWNER_ID");
  });
});

describe("due dates", () => {
  /** The letter the bot sends when the button is pressed at this moment. */
  async function letterAt(data, now) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const send = await connect();
    await send(choice(data));
    const [request] = saved();
    return readLetter(request.address.searchParams.get("documentId"), request.body.fields.data.stringValue);
  }

  const at = (day, hour = 12) => new Date(Date.UTC(2026, 11, day, hour)); // 21 December 2026 is a Monday

  it("sends due dates that the app knows", async () => {
    for (const horizon of horizons) expect((await letterAt(horizon, at(21))).horizon).toBe(horizon);
  });

  it("uses the local day, not the UTC day", async () => {
    expect((await letterAt("today", at(21, 23))).date).toBe("2026-12-22");
  });

  it("moves the due date if the letter waited", async () => {
    const task = async (data, day, opened) => taskFromLetter("a", await letterAt(data, at(day)), opened, [{ sortOrder: -20 }]);
    expect(await task("today", 21, "2026-12-21")).toMatchObject({ id: "a", horizon: "today", list: "personal", origin: "family", sortOrder: -30 });
    expect((await task("today", 21, "2026-12-22")).horizon).toBe("overdue");
    expect((await task("tomorrow", 21, "2026-12-22")).horizon).toBe("today");
    expect((await task("next_week", 26, "2026-12-28")).horizon).toBe("this_week");
    expect(await task("print", 21, "2027-01-15")).toMatchObject({ horizon: "print", list: "personal", origin: "family", sortOrder: -10 });
  });

  it("waits while the list is still at an earlier day", async () => {
    const letter = await letterAt("today", at(22));
    expect(taskFromLetter("a", letter, "2026-12-21", [])).toBeNull();
    expect(taskFromLetter("a", letter, null, [])).toBeNull();
  });
});
