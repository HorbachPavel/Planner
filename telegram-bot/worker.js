// The Telegram bot that adds tasks to the FocusFlow inbox. It runs on Cloudflare Workers:
// this whole file is pasted into the Cloudflare editor (see README.md in this folder).
//
// The bot stores nothing. It locks every task with the public key of the inbox,
// so it can add tasks but can't read the list. FocusFlow gives it a report about the tasks it has sent.
// Texts are never written to the log.
//
// Settings (Cloudflare -> Settings -> Variables and Secrets):
//   BOT_TOKEN          secret  token from @BotFather
//   FIREBASE_PASSWORD  secret  password of the bot's user in Firebase
//   FIREBASE_EMAIL     text    email of the bot's user in Firebase
//   MAILBOX_CODE       text    code from FocusFlow: Account -> Telegram inbox
//   FAMILY_IDS         text    Telegram numbers of the people who may add tasks, separated by commas
//   OWNER_ID           text    Telegram number of the person who gets the notices

// Not secret, the same values as in src/lib/firebase.ts.
const projectId = "focusflow-717b1";
const apiKey = "AIzaSyAvvsfezTUq81i_a42aI8AyYtu_vcUO6V8";

/** Decides when "today" ends. */
const timeZone = "Europe/Warsaw";

const requiredSettings = ["BOT_TOKEN", "FIREBASE_PASSWORD", "FIREBASE_EMAIL", "MAILBOX_CODE", "FAMILY_IDS", "OWNER_ID"];

// The names are the due dates of FocusFlow (`horizons` in src/lib/plannerDocument.ts).
const choices = {
  overdue: "Просрочено",
  today: "Сегодня",
  tomorrow: "Завтра",
  this_week: "На этой неделе",
  next_week: "На следующей неделе",
  later: "Позже",
  print: "3D-печать",
};
const cancelChoice = "cancel";

/** The buttons that are always on the screen. The same actions are in the menu of the bot. */
const actions = {
  task: "Поставить задачу",
  status: "Посмотреть статус моих задач",
  print: "Поставить задачу на 3D-принтер",
};

const keyboard = {
  keyboard: Object.values(actions).map((text) => [{ text }]),
  resize_keyboard: true,
  is_persistent: true,
};

/** An answer to this message is a print task: the bot itself remembers nothing. */
const printPrompt = "Что напечатать? Ответьте одним сообщением, можно со ссылкой на модель.";

/** Done tasks are shown for this many days. */
const doneDays = 14;
const longestTitle = 200;
/** Telegram does not take messages over 4096 characters. */
const longestList = 3500;

const helpText = "Напишите задачу одним сообщением, а потом выберите срок кнопкой. Если строк несколько, первая станет названием, остальные — заметкой.";

const worker = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/setup") return setup(url.origin, env);
    if (request.method === "POST" && url.pathname === "/done") return onDone(request, env);
    if (request.method !== "POST" || url.pathname !== "/telegram") return new Response("Not found", { status: 404 });
    if (!env.BOT_TOKEN || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== await webhookSecret(env)) {
      return new Response("Forbidden", { status: 403 });
    }
    try {
      const update = await request.json();
      if (update.callback_query) await onChoice(update.callback_query, env, url.origin);
      else if (update.message) await onMessage(update.message, env, url.origin);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Unknown error");
    }
    // Always "ok": otherwise Telegram keeps sending the same message again.
    return new Response("ok");
  },
};

export default worker;

/** Opened once in the browser: checks the settings and connects the bot to Telegram. */
async function setup(origin, env) {
  const missing = requiredSettings.filter((name) => !env[name]);
  if (missing.length) return page(`Не заполнены настройки: ${missing.join(", ")}`);
  try {
    readMailboxCode(env);
  } catch {
    return page("MAILBOX_CODE скопирован не полностью. Возьмите его в FocusFlow: Account → Telegram inbox.");
  }
  try {
    await signIn(env);
  } catch (error) {
    return page(`Firebase не пускает бота. Проверьте FIREBASE_EMAIL и FIREBASE_PASSWORD. (${error.message})`);
  }
  try {
    await telegram(env, "setWebhook", {
      url: `${origin}/telegram`,
      secret_token: await webhookSecret(env),
      allowed_updates: ["message", "callback_query"],
    });
    await telegram(env, "setMyCommands", {
      commands: Object.entries(actions).map(([command, description]) => ({ command, description })),
    });
  } catch (error) {
    return page(`Telegram не принимает бота. Проверьте BOT_TOKEN. (${error.message})`);
  }
  try {
    await readReport(env);
  } catch {
    return page("Бот подключён, но не сможет показывать статус задач. Обновите правила Firestore (см. README) и откройте эту страницу ещё раз.");
  }
  return page("Всё готово: бот подключён. Напишите ему в Telegram.");
}

function page(text) {
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

async function onMessage(message, env, origin) {
  if (message.chat.type !== "private" || !message.from) return;
  const chat = message.chat.id;
  const text = (message.text ?? "").trim();
  if (!isFamily(message.from.id, env)) {
    // Needed once, to fill in the settings. Strangers get no other answer.
    if (text.startsWith("/start")) await telegram(env, "sendMessage", { chat_id: chat, text: `Ваш номер в Telegram: ${message.from.id}` });
    return;
  }
  // Checked before the print prompt: a pressed button may also count as an answer to it.
  const action = Object.keys(actions).find((name) => text === actions[name] || text === `/${name}`);
  if (action === "status") return sendStatus(chat, env);
  if (action === "print") return askWhatToPrint(chat, env);
  const prompt = message.reply_to_message;
  const isPrintTask = Boolean(prompt?.from?.is_bot && prompt.text?.endsWith(printPrompt));
  if (action === "task" || !text || text.startsWith("/")) {
    const intro = text ? "" : "Я понимаю только текст. ";
    if (!text && isPrintTask) return askWhatToPrint(chat, env, intro);
    await telegram(env, "sendMessage", { chat_id: chat, text: intro + helpText, reply_markup: keyboard });
    return;
  }
  if (isPrintTask) return addPrintTask(message, text, env, origin);
  await telegram(env, "sendMessage", {
    chat_id: chat,
    text: "Когда нужно сделать?",
    // The answer keeps a link to the task, so the bot does not have to remember it.
    reply_parameters: { message_id: message.message_id },
    reply_markup: {
      inline_keyboard: [
        [button("today"), button("tomorrow")],
        [button("this_week"), button("next_week")],
        [button("later"), button("overdue")],
        [{ text: "Отмена", callback_data: cancelChoice }],
      ],
    },
  });
}

function askWhatToPrint(chat, env, intro = "") {
  return telegram(env, "sendMessage", {
    chat_id: chat,
    text: intro + printPrompt,
    reply_markup: { force_reply: true, input_field_placeholder: "Что напечатать?" },
  });
}

async function addPrintTask(message, text, env, origin) {
  const chat = message.chat.id;
  let title;
  try {
    title = await addTask(env, origin, chat, message.message_id, text, "print");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unknown error");
    await askWhatToPrint(chat, env, "Не получилось сохранить, попробуйте чуть позже. ");
    return;
  }
  await settle([
    // Brings the buttons back: the prompt has replaced them.
    telegram(env, "sendMessage", { chat_id: chat, text: addedText(title, "print"), reply_markup: keyboard }),
    tellOwner(env, message.from, title, "print"),
  ]);
}

async function sendStatus(chat, env) {
  let text;
  try {
    text = statusText(await readReport(env), new Date());
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unknown error");
    text = "Не получилось посмотреть статус. Попробуйте чуть позже.";
  }
  await telegram(env, "sendMessage", { chat_id: chat, text, link_preview_options: { is_disabled: true }, reply_markup: keyboard });
}

/** `list` is the report from src/lib/report.ts, or null if there is none yet. */
function statusText(list, now) {
  if (!list) return "Статусов пока нет. Они появятся после следующей новой задачи, когда планировщик откроют.";
  const oldest = now.getTime() - doneDays * 24 * 60 * 60 * 1000;
  const open = list.tasks.filter((task) => !task.completedAt);
  const done = list.tasks
    .filter((task) => task.completedAt && Date.parse(task.completedAt) >= oldest)
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  return [
    ...section("Открытые", open, (task) => dueName(task.horizon)),
    "",
    ...section("Закрытые за 2 недели", done, (task) => localTime(task.completedAt, { day: "2-digit", month: "2-digit" })),
    "",
    `Данные на ${localTime(list.updatedAt, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}. Новые задачи появятся здесь, когда планировщик откроют.`,
  ].join("\n");
}

function section(name, tasks, details) {
  if (!tasks.length) return [`${name}: нет`];
  const lines = [];
  let length = 0;
  for (const task of tasks) {
    const title = task.title.length > longestTitle ? `${task.title.slice(0, longestTitle)}…` : task.title;
    const line = `• ${title} — ${details(task)}`;
    length += line.length + 1;
    if (length > longestList / 2) break;
    lines.push(line);
  }
  if (lines.length < tasks.length) lines.push(`…и ещё ${tasks.length - lines.length}`);
  return [`${name} (${tasks.length}):`, ...lines];
}

function localTime(value, parts) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone, ...parts }).format(new Date(value));
}

function dueName(choice) {
  return choice === "print" ? choices.print : (choices[choice] ?? "").toLowerCase();
}

function addedText(title, choice) {
  return `Добавлено ✅\n${title}\n${dueText(choice)}`;
}

function dueText(choice) {
  return choice === "print" ? "Раздел: 3D-печать" : `Срок: ${dueName(choice)}`;
}

function tellOwner(env, sender, title, choice) {
  return telegram(env, "sendMessage", { chat_id: env.OWNER_ID, text: `Новая задача от ${sender.first_name}:\n${title}\n${dueText(choice)}` });
}

/** For messages sent after a task is saved: problems with them must not look like a failure. */
async function settle(messages) {
  for (const result of await Promise.allSettled(messages)) {
    if (result.status === "rejected") console.error(result.reason.message);
  }
}

/** Puts a task into the inbox and returns its title. */
async function addTask(env, origin, chat, messageId, text, choice) {
  const letter = {
    ...createLetter(text, choice, new Date()),
    receipt: `${origin}/done#${await createTicket(env, chat, messageId)}`,
    reportKey: toBase64(await reportKey(env)),
  };
  await putIntoInbox(env, `${chat}/${messageId}`, letter);
  return letter.title;
}

function button(choice) {
  return { text: choices[choice], callback_data: choice };
}

async function onChoice(query, env, origin) {
  const question = query.message;
  if (!question || question.chat.type !== "private" || !isFamily(query.from.id, env)) return;
  const place = { chat_id: question.chat.id, message_id: question.message_id };
  if (query.data === cancelChoice) {
    await telegram(env, "editMessageText", { ...place, text: "Отменено, задача не добавлена." });
    await answer(env, query);
    return;
  }
  if (!Object.hasOwn(choices, query.data)) {
    // A button sent by an older version of the bot.
    await telegram(env, "editMessageText", { ...place, text: "Эти кнопки устарели. Пришлите задачу ещё раз." });
    await answer(env, query);
    return;
  }
  const source = question.reply_to_message;
  const text = (source?.text ?? "").trim();
  if (!text) {
    await telegram(env, "editMessageText", { ...place, text: "Не вижу текста задачи. Пришлите её ещё раз." });
    await answer(env, query);
    return;
  }

  let title;
  try {
    title = await addTask(env, origin, question.chat.id, source.message_id, text, query.data);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unknown error");
    await answer(env, query, "Не получилось сохранить. Нажмите кнопку ещё раз чуть позже.");
    return;
  }
  await settle([
    telegram(env, "editMessageText", { ...place, text: addedText(title, query.data) }),
    answer(env, query),
    tellOwner(env, query.from, title, query.data),
  ]);
}

/**
 * FocusFlow calls this when a task is done. It sends only the ticket of the original message,
 * so the bot learns nothing about the list.
 */
async function onDone(request, env) {
  const reply = (status) => new Response(null, { status, headers: { "Access-Control-Allow-Origin": "*" } });
  const ticket = (await request.text()).trim();
  const [, chat, message] = /^(\d+)\.(\d+)\.[0-9a-f]{64}$/.exec(ticket) ?? [];
  if (!env.BOT_TOKEN || !chat || !isFamily(chat, env) || ticket !== await createTicket(env, chat, message)) return reply(403);
  try {
    await telegram(env, "sendMessage", { chat_id: Number(chat), text: "Сделано ✅", reply_parameters: { message_id: Number(message) } });
    return reply(200);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unknown error");
    // 410: the message was deleted or the bot was blocked, so trying again would not help.
    return reply(error.status === 400 || error.status === 403 ? 410 : 502);
  }
}

/** Allows one thing only: to answer "done" to this message. Signed with the token, so it can't be made up. */
async function createTicket(env, chat, message) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(`focusflow-ticket/${env.BOT_TOKEN}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${chat}.${message}`));
  return `${chat}.${message}.${toHex(signature)}`;
}

/** Removes the "loading" mark from the button; `alert` is shown in a window. */
function answer(env, query, alert) {
  return telegram(env, "answerCallbackQuery", { callback_query_id: query.id, ...(alert ? { text: alert, show_alert: true } : {}) });
}

function isFamily(id, env) {
  return (env.FAMILY_IDS ?? "").split(/[\s,;]+/).includes(String(id));
}

function createLetter(text, choice, now) {
  const [title, ...rest] = text.trim().split(/\r?\n/);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return {
    version: 1,
    title: title.trim(),
    notes: rest.join("\n").trim(),
    horizon: choice,
    date,
    createdAt: now.toISOString(),
  };
}

async function telegram(env, method, body) {
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw Object.assign(new Error(`Telegram ${method}: ${details.description ?? response.status}`), { status: response.status });
  }
}

/** Proves that a request really comes from Telegram. Made from the token, so it is not one more setting. */
async function webhookSecret(env) {
  return hash(`focusflow-webhook/${env.BOT_TOKEN}`);
}

async function hash(text) {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Firebase

/** Kept while this copy of the bot is running, so it does not sign in for every task. */
let session = null;

async function signIn(env) {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD, returnSecureToken: true }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Firebase sign-in: ${result.error?.message ?? response.status}`);
  session = { token: result.idToken, expires: Date.now() + (Number(result.expiresIn) - 300) * 1000 };
  return session.token;
}

async function putIntoInbox(env, source, letter) {
  const { uid, publicKey } = readMailboxCode(env);
  // The same message always gets the same id: a button pressed twice does not add two tasks.
  const id = `tg-${(await hash(`${uid}/${source}`)).slice(0, 32)}`;
  const data = await sealLetter(uid, publicKey, id, letter);
  await firestore(env, `users/${uid}/inbox?documentId=${id}`, 409, { // 409: already there
    method: "POST",
    body: JSON.stringify({ fields: { data: { stringValue: data } } }),
  });
}

/** The report about the tasks from this bot, or null if FocusFlow has not made one yet. */
async function readReport(env) {
  const { uid } = readMailboxCode(env);
  const response = await firestore(env, `users/${uid}/report/family`, 404);
  if (response.status === 404) return null;
  const bytes = fromBase64((await response.json()).fields.data.stringValue);
  const key = await crypto.subtle.importKey("raw", await reportKey(env), "AES-GCM", false, ["decrypt"]);
  let text;
  try {
    text = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(`${uid}/report`) },
      key,
      bytes.slice(12),
    );
  } catch {
    return null; // Locked with the key of an old token: the next task brings the new key.
  }
  return JSON.parse(new TextDecoder().decode(text));
}

/** Locks the report. Made from the token, so it is not one more setting; every task brings it to FocusFlow. */
async function reportKey(env) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`focusflow-report/${env.BOT_TOKEN}`)));
}

/** Throws unless the request succeeded or was answered with `expectedStatus`. */
async function firestore(env, path, expectedStatus, options = {}) {
  const token = session && session.expires > Date.now() ? session.token : await signIn(env);
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  });
  if (response.ok || response.status === expectedStatus) return response;
  session = null;
  throw new Error(`Firestore: ${response.status}`);
}

// Encryption. The app opens the letters in src/lib/inbox.ts and makes the report in src/lib/report.ts:
// the formats must stay the same in both places.

function readMailboxCode(env) {
  const [uid, key] = env.MAILBOX_CODE.trim().split(".");
  const publicKey = fromBase64(key ?? "");
  if (!uid || publicKey.length !== 65) throw new Error("Wrong MAILBOX_CODE");
  return { uid, publicKey };
}

/** Locks a letter so that only the owner of the inbox can open it. */
async function sealLetter(uid, publicKey, id, letter) {
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const recipient = await crypto.subtle.importKey("raw", publicKey, curve, false, []);
  const pair = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const ownPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: recipient }, pair.privateKey, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array([...ownPublicKey, ...publicKey]), info: encoder.encode("focusflow-inbox") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(`${uid}/inbox/${id}`) },
    key,
    encoder.encode(JSON.stringify(letter)),
  ));
  return toBase64(new Uint8Array([...ownPublicKey, ...iv, ...sealed]));
}

function toBase64(bytes) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
