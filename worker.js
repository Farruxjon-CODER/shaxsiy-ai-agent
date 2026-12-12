/**
 * Shaxsiy AI agent — Telegram bot, Cloudflare Workers'da (bepul, 24/7) ishlaydi.
 * AI: Google Gemini API (bepul tarif).
 *
 * Kerakli sozlamalar (Cloudflare -> Worker -> Settings):
 *   KV binding:  DB                    (Workers KV namespace)
 *   Secret:      TELEGRAM_BOT_TOKEN    (@BotFather tokeni)
 *   Secret:      GEMINI_API_KEY        (aistudio.google.com dan)
 *   Variable:    ALLOWED_USER_ID       (sizning Telegram ID'ingiz; bo'sh bo'lsa bot o'zi aytadi)
 * Ixtiyoriy:
 *   TAVILY_API_KEY  (yaxshiroq internet qidiruvi, oyiga 1000 ta bepul)
 *   OWNER_NAME, TIMEZONE (standart: Asia/Tashkent), GEMINI_MODELS (vergul bilan)
 * Cron trigger:  "* * * * *"  (har daqiqada eslatmalarni tekshiradi)
 * O'rnatgandan keyin bir marta oching:  https://<worker-manzili>/setup
 */

const DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"];
const MAX_HISTORY = 30; // saqlanadigan oxirgi xabarlar soni
const MAX_STEPS = 8; // bitta xabarga eng ko'p asbob aylanishi
const DEADLINE_MS = 25_000; // Cloudflare waitUntil chegarasi 30 soniya
const MAX_INLINE_BYTES = 3 * 1024 * 1024;
const UA = "Mozilla/5.0 (compatible; PersonalTelegramAgent/1.0)";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/setup") return setup(url, env);
    if (url.pathname === "/webhook" && request.method === "POST") {
      const expected = await webhookSecret(env);
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== expected) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await request.json();
      // Telegram'ga darhol "OK" qaytaramiz, javobni fonda tayyorlaymiz
      ctx.waitUntil(handleUpdate(update, env).catch((e) => console.error("update error", e?.stack || e)));
      return new Response("ok");
    }
    return new Response("Shaxsiy AI agent ishlayapti ✅", { headers: { "content-type": "text/plain; charset=utf-8" } });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(fireDueReminders(env));
  },
};

// ===========================================================================
// Sozlash: webhook va buyruqlar menyusi
// ===========================================================================

async function webhookSecret(env) {
  const data = new TextEncoder().encode("tg-webhook:" + env.TELEGRAM_BOT_TOKEN);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

async function setup(url, env) {
  const problems = [];
  if (!env.TELEGRAM_BOT_TOKEN) problems.push("TELEGRAM_BOT_TOKEN secret qo'shilmagan");
  if (!env.GEMINI_API_KEY) problems.push("GEMINI_API_KEY secret qo'shilmagan");
  if (!env.DB) problems.push("KV namespace 'DB' nomi bilan ulanmagan");
  if (problems.length) return text("❌ Sozlash tugallanmagan:\n- " + problems.join("\n- "), 500);

  const hook = await tg(env, "setWebhook", {
    url: `${url.origin}/webhook`,
    secret_token: await webhookSecret(env),
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  await tg(env, "setMyCommands", {
    commands: [
      { command: "new", description: "Yangi suhbat" },
      { command: "tasks", description: "Vazifalar" },
      { command: "reminders", description: "Eslatmalar" },
      { command: "memory", description: "Xotira" },
      { command: "help", description: "Yordam" },
    ],
  });
  const me = await tg(env, "getMe", {});
  if (!hook.ok) return text("❌ Webhook o'rnatilmadi: " + JSON.stringify(hook), 500);
  return text(
    `✅ Tayyor! Bot @${me.result?.username} ulandi.\n` +
      `Endi Telegram'da botga /start yozing.\n` +
      (env.ALLOWED_USER_ID ? "" : "\n⚠️ ALLOWED_USER_ID hali qo'yilmagan — bot sizga ID raqamingizni aytadi."),
  );
}

function text(body, status = 200) {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

// ===========================================================================
// Telegram
// ===========================================================================

async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => ({ ok: false }));
}

function toHtml(s) {
  let out = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  out = out.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, "<pre>$1</pre>");
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([\s\S]+?)\*\*/g, "<b>$1</b>");
  out = out.replace(/^#{1,6}\s*(.+)$/gm, "<b>$1</b>");
  out = out.replace(/^\s*[*-]\s+/gm, "• ");
  return out;
}

function splitText(s, limit = 4000) {
  const chunks = [];
  while (s.length > limit) {
    let cut = s.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = limit;
    chunks.push(s.slice(0, cut));
    s = s.slice(cut).replace(/^\n+/, "");
  }
  if (s) chunks.push(s);
  return chunks;
}

async function sendText(env, chatId, s) {
  for (const chunk of splitText(s || "✅")) {
    const r = await tg(env, "sendMessage", { chat_id: chatId, text: toHtml(chunk), parse_mode: "HTML" });
    if (!r.ok) await tg(env, "sendMessage", { chat_id: chatId, text: chunk });
  }
}

async function downloadTgFile(env, fileId) {
  const info = await tg(env, "getFile", { file_id: fileId });
  if (!info.ok) throw new Error("Faylni Telegram'dan olib bo'lmadi");
  const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${info.result.file_path}`);
  return new Uint8Array(await res.arrayBuffer());
}

function toBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ===========================================================================
// Xabarlarni qabul qilish
// ===========================================================================

const HELP =
  "Salom! Men sizning shaxsiy AI yordamchingizman 🤖 (24/7 ishlayman)\n\n" +
  "Menga oddiy yozing, masalan:\n" +
  "• «Mening ismim Ali, eslab qol»\n" +
  "• «Ertaga soat 9 da shifokorga borishni eslat»\n" +
  "• «Har kuni 7:00 da sport qilishni eslatib tur»\n" +
  "• «Ro'yxatga qo'sh: non, sut olish»\n" +
  "• «Dollar kursi qancha?»  • «Ertaga Toshkentda ob-havo?»\n" +
  "• Rasm yoki PDF yuborib: «Shuni tushuntir»\n\n" +
  "Buyruqlar: /new — yangi suhbat, /tasks, /reminders, /memory";

async function handleUpdate(update, env) {
  const msg = update.message;
  if (!msg || !msg.chat) return;
  const chatId = msg.chat.id;
  const userId = msg.from?.id;
  const allowed = String(env.ALLOWED_USER_ID || "").match(/\d+/g) || [];

  if (!allowed.includes(String(userId))) {
    if (!allowed.length) {
      await tg(env, "sendMessage", {
        chat_id: chatId,
        text: `Bot hali sozlanmagan.\nSizning Telegram ID raqamingiz: ${userId}\n\nCloudflare'da ALLOWED_USER_ID = ${userId} deb yozing.`,
      });
    } else {
      await tg(env, "sendMessage", { chat_id: chatId, text: "Kechirasiz, bu shaxsiy bot." });
    }
    return;
  }

  const t = (msg.text || "").trim();
  if (t.startsWith("/")) {
    const cmd = t.split(/[\s@]/)[0];
    if (cmd === "/start" || cmd === "/help") return sendText(env, chatId, HELP);
    if (cmd === "/new") {
      await env.DB.delete(`hist:${chatId}`);
      return sendText(env, chatId, "🆕 Yangi suhbat boshlandi. Xotira, vazifalar va eslatmalar joyida.");
    }
    if (cmd === "/tasks") return sendText(env, chatId, await runTool(env, chatId, "list_tasks", {}));
    if (cmd === "/reminders") return sendText(env, chatId, await runTool(env, chatId, "list_reminders", {}));
    if (cmd === "/memory") return sendText(env, chatId, "🧠 Siz haqingizda bilganlarim:\n" + (await factsText(env)));
  }

  // Foydalanuvchi xabarini Gemini "parts" ga aylantiramiz
  const parts = [];
  try {
    if (msg.photo?.length) {
      const photo = msg.photo[msg.photo.length - 1];
      const bytes = await downloadTgFile(env, photo.file_id);
      parts.push({ inlineData: { mimeType: "image/jpeg", data: toBase64(bytes) } });
      parts.push({ text: msg.caption || "Bu rasmga qarab chiq." });
    } else if (msg.document) {
      const doc = msg.document;
      const mime = (doc.mime_type || "").toLowerCase();
      if ((doc.file_size || 0) > MAX_INLINE_BYTES) {
        return sendText(env, chatId, "Fayl juda katta. 3 MB gacha bo'lgan fayl yuboring.");
      }
      const bytes = await downloadTgFile(env, doc.file_id);
      if (mime === "application/pdf" || mime.startsWith("image/")) {
        parts.push({ inlineData: { mimeType: mime, data: toBase64(bytes) } });
      } else if (mime.startsWith("text/") || /\.(txt|md|csv|json|log|py|js|html|xml)$/i.test(doc.file_name || "")) {
        const body = new TextDecoder().decode(bytes).slice(0, 60_000);
        parts.push({ text: `Fayl: ${doc.file_name}\n---\n${body}\n---` });
      } else {
        return sendText(env, chatId, "Bu turdagi faylni o'qiy olmayman. PDF, rasm yoki matnli fayl yuboring.");
      }
      parts.push({ text: msg.caption || `Bu faylni (${doc.file_name}) ko'rib chiq.` });
    } else if (msg.voice || msg.audio) {
      const media = msg.voice || msg.audio;
      if ((media.file_size || 0) > MAX_INLINE_BYTES) return sendText(env, chatId, "Ovozli xabar juda uzun.");
      const bytes = await downloadTgFile(env, media.file_id);
      parts.push({ inlineData: { mimeType: media.mime_type || "audio/ogg", data: toBase64(bytes) } });
      parts.push({ text: "Bu ovozli xabarni tinglab, unga javob ber (xuddi matn yozilgandek)." });
    } else if (t) {
      parts.push({ text: t });
    } else {
      return;
    }
  } catch (e) {
    return sendText(env, chatId, "❌ Faylni o'qishda xato: " + e.message);
  }

  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" });
  const reply = await agentReply(env, chatId, parts);
  await sendText(env, chatId, reply);
}

// ===========================================================================
// Agent: Gemini bilan suhbat sikli
// ===========================================================================

function systemPrompt(env, facts) {
  const owner = (env.OWNER_NAME || "").trim();
  return `Sen ${owner ? owner + "ning" : "egangning"} shaxsiy AI yordamchisisan. Telegram orqali faqat bitta odam bilan gaplashasan.

Hozirgi vaqt: ${nowLocalText(env)} (vaqt zonasi: ${tz(env)}).

Til: foydalanuvchi qaysi tilda yozsa, o'sha tilda javob ber (odatda o'zbek tilida, lotin yozuvida).
Uslub: qisqa, aniq, do'stona. Telegram'ga mos: jadval va sarlavhalarsiz, kerak bo'lsa oddiy ro'yxat. **qalin** ishlatsang bo'ladi.

Imkoniyatlaring (asboblar):
- Xotira: foydalanuvchi o'zi haqida muhim narsa aytsa (ism, oila, ish, odatlar, afzalliklar, muhim sanalar), so'ramasa ham remember_fact bilan yozib qo'y. Eskirganini forget_fact bilan o'chir.
- Vazifalar (add_task, list_tasks, complete_task, delete_task) va qaydlar (save_note, search_notes, delete_note).
- Eslatmalar: set_reminder. "Ertaga", "2 soatdan keyin" kabi vaqtlarni yuqoridagi hozirgi vaqtga qarab aniq vaqtga (YYYY-MM-DDTHH:MM) aylantir.
- Internet: web_search (qidiruv), fetch_url (sahifani o'qish), get_weather (ob-havo), get_currency_rates (O'zbekiston Markaziy banki kurslari). Yangi ma'lumot kerak bo'lsa albatta ishlat va manbani qisqa ko'rsat.

Qoidalar:
- Biror narsani o'chirishdan oldin, foydalanuvchi aniq aytmagan bo'lsa, so'rab ol.
- Bilmasang — to'qima, qidir yoki "bilmayman" de.
- Asbobni ishlatib bo'lgach, natijani bir-ikki jumlada ayt.

Foydalanuvchi haqida bilganlaring:
${facts}`;
}

async function agentReply(env, chatId, userParts) {
  const started = Date.now();
  let history = (await env.DB.get(`hist:${chatId}`, "json")) || [];
  history.push({ role: "user", parts: userParts });

  const models = (env.GEMINI_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const modelList = models.length ? models : DEFAULT_MODELS;
  let modelIdx = 0;
  let replyText = "";

  for (let step = 0; step < MAX_STEPS; step++) {
    if (Date.now() - started > DEADLINE_MS) {
      replyText = "⏳ Bu savol juda ko'p vaqt oldi. Iltimos, soddaroq qilib qayta so'rang.";
      break;
    }
    const system = systemPrompt(env, await factsText(env));
    let data;
    try {
      data = await callGemini(env, modelList[modelIdx], system, history);
    } catch (e) {
      // Kunlik bepul limit tugasa — keyingi modelga o'tamiz (faqat navbat boshida)
      if (e.status === 429 && step === 0 && modelIdx < modelList.length - 1) {
        modelIdx++;
        step--;
        continue;
      }
      replyText = geminiErrorText(e);
      if (e.status === 400) history = []; // buzilgan tarix — tozalaymiz
      else history.pop();
      await saveHistory(env, chatId, history);
      return replyText;
    }

    const cand = data.candidates?.[0];
    if (!cand?.content?.parts?.length) {
      const reason = data.promptFeedback?.blockReason || cand?.finishReason || "noma'lum";
      replyText = `Kechirasiz, bu so'rovga javob bera olmayman (${reason}).`;
      history.pop();
      break;
    }
    // Model javobini o'zgartirmasdan saqlaymiz (thoughtSignature'lar muhim)
    history.push(cand.content);

    const calls = cand.content.parts.filter((p) => p.functionCall);
    if (!calls.length) {
      replyText = cand.content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
      if (cand.finishReason === "MAX_TOKENS") replyText += "\n\n(Javob kesildi — \"davom et\" deb yozing.)";
      break;
    }

    const responses = [];
    for (const p of calls) {
      const { name, args, id } = p.functionCall;
      let result;
      try {
        result = await runTool(env, chatId, name, args || {});
      } catch (e) {
        result = "Xato: " + e.message;
      }
      const fr = { name, response: { result } };
      if (id) fr.id = id;
      responses.push({ functionResponse: fr });
    }
    history.push({ role: "user", parts: responses });
    if (step === MAX_STEPS - 1) replyText = "Bu vazifa juda ko'p qadam talab qildi. Soddaroq qilib so'rang.";
  }

  await saveHistory(env, chatId, history);
  return replyText || "✅";
}

async function callGemini(env, model, system, contents) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
    generationConfig: { maxOutputTokens: 4096 },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const errText = await res.text();
    if (res.status >= 500 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    const err = new Error(errText.slice(0, 500));
    err.status = res.status;
    console.error("gemini error", model, res.status, errText.slice(0, 500));
    throw err;
  }
}

function geminiErrorText(e) {
  if (e.status === 429) return "⏳ Bugungi bepul limit tugadi yoki juda tez yozyapsiz. Bir daqiqadan keyin (yoki ertaga) qayta urinib ko'ring.";
  if (e.status === 400) return "❌ So'rovda xato bo'ldi, suhbatni yangiladim. Qaytadan yozing.\n(" + e.message.slice(0, 200) + ")";
  if (e.status === 401 || e.status === 403) return "❌ GEMINI_API_KEY noto'g'ri yoki sizning hududingizda ishlamayapti.";
  if (e.status === 404) return "❌ Gemini modeli topilmadi. GEMINI_MODELS sozlamasini tekshiring.";
  return `❌ Gemini serverida xato (${e.status || "tarmoq"}). Birozdan keyin urinib ko'ring.`;
}

async function saveHistory(env, chatId, history) {
  // Katta rasm/PDF ma'lumotlarini tarixda saqlamaymiz
  const slim = history.map((c) => ({
    ...c,
    parts: c.parts.map((p) => (p.inlineData ? { text: `[${p.inlineData.mimeType} fayl yuborilgan edi]` } : p)),
  }));
  // Eski xabarlarni kesamiz — har doim oddiy foydalanuvchi xabaridan boshlanishi kerak
  while (slim.length > MAX_HISTORY || (slim.length && !isUserTextTurn(slim[0]))) slim.shift();
  await env.DB.put(`hist:${chatId}`, JSON.stringify(slim));
}

function isUserTextTurn(c) {
  return c.role === "user" && c.parts.some((p) => p.text) && !c.parts.some((p) => p.functionResponse);
}

// ===========================================================================
// Asboblar (function declarations)
// ===========================================================================

const S = (description, extra = {}) => ({ type: "string", description, ...extra });
const obj = (properties, required = []) => ({ type: "object", properties, required });

const TOOL_DECLARATIONS = [
  { name: "remember_fact", description: "Foydalanuvchi haqida muhim faktni doimiy xotiraga yozish. Bitta fakt = bitta qisqa jumla.", parameters: obj({ fact: S("Eslab qolinadigan fakt") }, ["fact"]) },
  { name: "forget_fact", description: "Xotiradagi faktni ID bo'yicha o'chirish.", parameters: obj({ fact_id: S("Fakt ID") }, ["fact_id"]) },
  { name: "add_task", description: "To-do ro'yxatiga vazifa qo'shish.", parameters: obj({ title: S("Vazifa matni"), due: S("Ixtiyoriy muddat: YYYY-MM-DD yoki YYYY-MM-DDTHH:MM"), priority: S("Muhimlik", { enum: ["past", "o'rta", "yuqori"] }) }, ["title"]) },
  { name: "list_tasks", description: "Vazifalar ro'yxatini ko'rsatish.", parameters: obj({ include_done: { type: "boolean", description: "Bajarilganlarni ham ko'rsatish" } }) },
  { name: "complete_task", description: "Vazifani bajarildi deb belgilash.", parameters: obj({ task_id: S("Vazifa ID") }, ["task_id"]) },
  { name: "delete_task", description: "Vazifani o'chirish.", parameters: obj({ task_id: S("Vazifa ID") }, ["task_id"]) },
  { name: "save_note", description: "Qayd (zametka) saqlash: g'oya, ro'yxat, havola, retsept va h.k.", parameters: obj({ title: S("Sarlavha"), content: S("Matn") }, ["title", "content"]) },
  { name: "search_notes", description: "Qaydlar ichidan qidirish. Bo'sh so'rov — oxirgi qaydlar.", parameters: obj({ query: S("Qidiruv so'zi") }) },
  { name: "delete_note", description: "Qaydni ID bo'yicha o'chirish.", parameters: obj({ note_id: S("Qayd ID") }, ["note_id"]) },
  { name: "set_reminder", description: "Belgilangan vaqtda Telegram orqali eslatma yuborish. Vaqt foydalanuvchining mahalliy vaqtida.", parameters: obj({ when: S("Mahalliy vaqt: YYYY-MM-DDTHH:MM"), text: S("Eslatma matni"), repeat: S("Takrorlash", { enum: ["none", "daily", "weekly"] }) }, ["when", "text"]) },
  { name: "list_reminders", description: "Kutilayotgan eslatmalar ro'yxati." },
  { name: "cancel_reminder", description: "Eslatmani bekor qilish.", parameters: obj({ reminder_id: S("Eslatma ID") }, ["reminder_id"]) },
  { name: "web_search", description: "Internetdan qidirish (yangiliklar, faktlar, narxlar va h.k.). Natija: sarlavha, havola, qisqa matn.", parameters: obj({ query: S("Qidiruv so'rovi") }, ["query"]) },
  { name: "fetch_url", description: "Veb-sahifa matnini o'qish (qidiruv natijasini batafsil ko'rish uchun).", parameters: obj({ url: S("To'liq URL") }, ["url"]) },
  { name: "get_weather", description: "Shahar uchun hozirgi ob-havo va 3 kunlik prognoz.", parameters: obj({ city: S("Shahar nomi, masalan Tashkent") }, ["city"]) },
  { name: "get_currency_rates", description: "O'zbekiston Markaziy banki rasmiy valyuta kurslari (so'mga nisbatan).", parameters: obj({ codes: S("Valyuta kodlari vergul bilan, masalan USD,EUR,RUB") }) },
];

const shortId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 6);

async function load(env, key, fallback) {
  return (await env.DB.get(key, "json")) || fallback;
}
async function save(env, key, value) {
  await env.DB.put(key, JSON.stringify(value));
}

async function factsText(env) {
  const facts = await load(env, "facts", []);
  return facts.length ? facts.map((f) => `- [${f.id}] ${f.text}`).join("\n") : "(hali hech narsa yo'q)";
}

async function runTool(env, chatId, name, a) {
  switch (name) {
    // ---------------- Xotira ----------------
    case "remember_fact": {
      const facts = await load(env, "facts", []);
      const item = { id: shortId(), text: String(a.fact || "").trim() };
      if (!item.text) return "Xato: fakt bo'sh";
      facts.push(item);
      await save(env, "facts", facts);
      return `Eslab qolindi [${item.id}]: ${item.text}`;
    }
    case "forget_fact": {
      const facts = await load(env, "facts", []);
      const left = facts.filter((f) => f.id !== a.fact_id);
      if (left.length === facts.length) return "Xato: bunday fakt topilmadi";
      await save(env, "facts", left);
      return "Fakt o'chirildi.";
    }
    // ---------------- Vazifalar ----------------
    case "add_task": {
      const tasks = await load(env, "tasks", []);
      const item = { id: shortId(), title: String(a.title || "").trim(), due: a.due || null, priority: a.priority || "o'rta", done: false };
      if (!item.title) return "Xato: vazifa matni bo'sh";
      tasks.push(item);
      await save(env, "tasks", tasks);
      return `Vazifa qo'shildi [${item.id}]: ${item.title}`;
    }
    case "list_tasks": {
      let tasks = await load(env, "tasks", []);
      if (!a.include_done) tasks = tasks.filter((t) => !t.done);
      if (!tasks.length) return "Vazifalar yo'q.";
      return tasks.map((t) => `${t.done ? "✅" : "⬜"} [${t.id}] ${t.title}${t.due ? ` (muddat: ${t.due})` : ""} — ${t.priority}`).join("\n");
    }
    case "complete_task":
    case "delete_task": {
      const tasks = await load(env, "tasks", []);
      const task = tasks.find((t) => t.id === a.task_id);
      if (!task) return "Xato: bunday vazifa topilmadi";
      if (name === "complete_task") task.done = true;
      await save(env, "tasks", name === "complete_task" ? tasks : tasks.filter((t) => t.id !== a.task_id));
      return name === "complete_task" ? `Bajarildi: ${task.title}` : "Vazifa o'chirildi.";
    }
    // ---------------- Qaydlar ----------------
    case "save_note": {
      const notes = await load(env, "notes", []);
      const item = { id: shortId(), title: String(a.title || "Nomsiz"), content: String(a.content || ""), created: nowLocalISO(env) };
      notes.push(item);
      await save(env, "notes", notes);
      return `Qayd saqlandi [${item.id}]: ${item.title}`;
    }
    case "search_notes": {
      let notes = await load(env, "notes", []);
      const q = String(a.query || "").toLowerCase().trim();
      if (q) notes = notes.filter((n) => (n.title + " " + n.content).toLowerCase().includes(q));
      notes = notes.slice(-15);
      if (!notes.length) return "Qayd topilmadi.";
      return notes.map((n) => `[${n.id}] ${n.title} (${n.created})\n${n.content}`).join("\n\n");
    }
    case "delete_note": {
      const notes = await load(env, "notes", []);
      const left = notes.filter((n) => n.id !== a.note_id);
      if (left.length === notes.length) return "Xato: bunday qayd topilmadi";
      await save(env, "notes", left);
      return "Qayd o'chirildi.";
    }
    // ---------------- Eslatmalar ----------------
    case "set_reminder": {
      const when = parseLocal(env, a.when);
      if (!when) return "Xato: vaqt formati noto'g'ri. Masalan: 2026-12-13T09:00";
      if (when.getTime() <= Date.now()) return `Xato: bu vaqt o'tib ketgan. Hozir: ${nowLocalISO(env)}`;
      const reminders = await load(env, "reminders", []);
      const item = { id: shortId(), chat_id: chatId, at: when.toISOString(), text: String(a.text || "").trim(), repeat: a.repeat || "none" };
      reminders.push(item);
      await save(env, "reminders", reminders);
      const rep = { daily: ", har kuni", weekly: ", har hafta" }[item.repeat] || "";
      return `Eslatma qo'yildi [${item.id}]: ${localISO(env, when)}${rep} — ${item.text}`;
    }
    case "list_reminders": {
      const reminders = (await load(env, "reminders", [])).sort((x, y) => x.at.localeCompare(y.at));
      if (!reminders.length) return "Eslatmalar yo'q.";
      return reminders.map((r) => `⏰ [${r.id}] ${localISO(env, new Date(r.at))} (${r.repeat}) — ${r.text}`).join("\n");
    }
    case "cancel_reminder": {
      const reminders = await load(env, "reminders", []);
      const left = reminders.filter((r) => r.id !== a.reminder_id);
      if (left.length === reminders.length) return "Xato: bunday eslatma topilmadi";
      await save(env, "reminders", left);
      return "Eslatma bekor qilindi.";
    }
    // ---------------- Internet ----------------
    case "web_search":
      return webSearch(env, String(a.query || ""));
    case "fetch_url":
      return fetchUrl(String(a.url || ""));
    case "get_weather":
      return getWeather(String(a.city || "Tashkent"));
    case "get_currency_rates":
      return getRates(String(a.codes || "USD,EUR,RUB"));
    default:
      return `Xato: noma'lum asbob ${name}`;
  }
}

// ===========================================================================
// Internet asboblari (bepul manbalar)
// ===========================================================================

async function webSearch(env, query) {
  if (!query) return "Xato: so'rov bo'sh";
  if (env.TAVILY_API_KEY) {
    try {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
        body: JSON.stringify({ query, max_results: 5, include_answer: true }),
      });
      if (res.ok) {
        const d = await res.json();
        const items = (d.results || []).map((r) => `• ${r.title}\n${r.url}\n${(r.content || "").slice(0, 400)}`);
        return (d.answer ? `Qisqa javob: ${d.answer}\n\n` : "") + items.join("\n\n");
      }
    } catch (e) {
      console.error("tavily", e);
    }
  }
  // Kalitsiz: DuckDuckGo
  try {
    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
      body: "q=" + encodeURIComponent(query),
    });
    const html = (await res.text()).slice(0, 200_000);
    const results = [];
    const re = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) && results.length < 6) {
      let link = m[1];
      const u = link.match(/uddg=([^&]+)/);
      if (u) link = decodeURIComponent(u[1]);
      results.push(`• ${stripTags(m[2])}\n${link}\n${stripTags(m[3])}`);
    }
    if (results.length) return results.join("\n\n");
  } catch (e) {
    console.error("ddg", e);
  }
  // Oxirgi zaxira: Vikipediya
  try {
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(query)}`,
      { headers: { "user-agent": UA } },
    );
    const d = await res.json();
    const items = (d.query?.search || []).map((s) => `• ${s.title}\nhttps://en.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, "_"))}\n${stripTags(s.snippet)}`);
    if (items.length) return "(Faqat Vikipediyadan topildi)\n\n" + items.join("\n\n");
  } catch (e) {
    console.error("wiki", e);
  }
  return "Hech narsa topilmadi (qidiruv xizmati javob bermadi).";
}

function stripTags(s) {
  return s
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x?27;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchUrl(url) {
  if (!/^https?:\/\//i.test(url)) return "Xato: URL http(s):// bilan boshlanishi kerak";
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/html,text/plain,application/json" }, redirect: "follow" });
    const type = res.headers.get("content-type") || "";
    if (!/text|json|xml/.test(type)) return `Bu sahifa matn emas (${type}).`;
    const raw = (await res.text()).slice(0, 300_000);
    const body = /html/.test(type) ? stripTags(raw) : raw;
    return body.slice(0, 7000) + (body.length > 7000 ? "\n[... qisqartirildi]" : "");
  } catch (e) {
    return "Xato: sahifani ochib bo'lmadi — " + e.message;
  }
}

const WMO = {
  0: "ochiq", 1: "asosan ochiq", 2: "qisman bulutli", 3: "bulutli", 45: "tuman", 48: "qirov tumani",
  51: "mayda shivalash", 53: "shivalash", 55: "kuchli shivalash", 61: "yengil yomg'ir", 63: "yomg'ir", 65: "kuchli yomg'ir",
  66: "muzli yomg'ir", 67: "kuchli muzli yomg'ir", 71: "yengil qor", 73: "qor", 75: "kuchli qor", 77: "qor donalari",
  80: "jala", 81: "kuchli jala", 82: "juda kuchli jala", 85: "qor yog'ishi", 86: "kuchli qor yog'ishi",
  95: "momaqaldiroq", 96: "do'l bilan momaqaldiroq", 99: "kuchli do'l bilan momaqaldiroq",
};

async function getWeather(city) {
  try {
    const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(city)}`)).json();
    const place = g.results?.[0];
    if (!place) return `Xato: "${city}" shahri topilmadi. Inglizcha nomini sinab ko'ring (masalan Samarkand).`;
    const params =
      `latitude=${place.latitude}&longitude=${place.longitude}&timezone=auto&forecast_days=3` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max`;
    const w = await (await fetch(`https://api.open-meteo.com/v1/forecast?${params}`)).json();
    const c = w.current;
    const lines = [
      `${place.name}, ${place.country} — hozir: ${c.temperature_2m}°C (his qilinishi ${c.apparent_temperature}°C), ${WMO[c.weather_code] || c.weather_code}, namlik ${c.relative_humidity_2m}%, shamol ${c.wind_speed_10m} km/soat`,
    ];
    w.daily.time.forEach((d, i) => {
      lines.push(`${d}: ${w.daily.temperature_2m_min[i]}…${w.daily.temperature_2m_max[i]}°C, ${WMO[w.daily.weather_code[i]] || ""}, yog'ingarchilik ehtimoli ${w.daily.precipitation_probability_max[i]}%`);
    });
    return lines.join("\n") + "\n(Manba: open-meteo.com)";
  } catch (e) {
    return "Xato: ob-havo xizmati javob bermadi — " + e.message;
  }
}

async function getRates(codes) {
  try {
    const list = await (await fetch("https://cbu.uz/uz/arkhiv-kursov-valyut/json/", { headers: { "user-agent": UA } })).json();
    const want = codes.toUpperCase().split(/[\s,]+/).filter(Boolean);
    const rows = list.filter((r) => !want.length || want.includes(r.Ccy));
    if (!rows.length) return "Bunday valyuta topilmadi.";
    return rows.map((r) => `${r.Nominal} ${r.Ccy} = ${r.Rate} so'm (o'zgarish: ${r.Diff})`).join("\n") + `\nSana: ${rows[0].Date} (Manba: cbu.uz)`;
  } catch (e) {
    return "Xato: Markaziy bank sayti javob bermadi — " + e.message;
  }
}

// ===========================================================================
// Eslatmalar (har daqiqada cron)
// ===========================================================================

async function fireDueReminders(env) {
  const reminders = await load(env, "reminders", []);
  const now = Date.now();
  const due = reminders.filter((r) => new Date(r.at).getTime() <= now);
  if (!due.length) return;

  const keep = reminders.filter((r) => new Date(r.at).getTime() > now);
  for (const r of due) {
    const late = now - new Date(r.at).getTime() > 10 * 60_000 ? " (kechikkan)" : "";
    await tg(env, "sendMessage", { chat_id: r.chat_id, text: `⏰ Eslatma${late}: ${r.text}` });
    if (r.repeat === "daily" || r.repeat === "weekly") {
      const step = (r.repeat === "daily" ? 1 : 7) * 86_400_000;
      let next = new Date(r.at).getTime();
      while (next <= now) next += step;
      keep.push({ ...r, at: new Date(next).toISOString() });
    }
  }
  await save(env, "reminders", keep);
}

// ===========================================================================
// Vaqt yordamchilari
// ===========================================================================

const tz = (env) => env.TIMEZONE || "Asia/Tashkent";

function tzOffsetMin(env, date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz(env), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const m = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+m.year, +m.month - 1, +m.day, +m.hour, +m.minute, +m.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}

function localISO(env, date) {
  return new Date(date.getTime() + tzOffsetMin(env, date) * 60000).toISOString().slice(0, 16);
}

const nowLocalISO = (env) => localISO(env, new Date());

function nowLocalText(env) {
  const d = new Date();
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: tz(env), weekday: "long" }).format(d);
  return `${localISO(env, d).replace("T", " ")}, ${weekday}`;
}

function parseLocal(env, s) {
  s = String(s || "").trim();
  if (!s) return null;
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) {
    const d = new Date(s);
    return isNaN(d) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T09:00";
  const guess = Date.parse(s.length === 16 ? s + ":00Z" : s + "Z");
  if (isNaN(guess)) return null;
  return new Date(guess - tzOffsetMin(env, new Date(guess)) * 60000);
}
