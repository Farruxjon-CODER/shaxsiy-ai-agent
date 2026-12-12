# 🤖 Shaxsiy AI agent — bulutda, bepul, 24/7

Telegram bot **Cloudflare Workers**da ishlaydi (bepul, uxlamaydi), AI — **Google Gemini** (bepul tarif).
Noutbukingiz o'chiq bo'lsa ham ishlaydi. Kompyuterga hech narsa o'rnatish shart emas — hammasi brauzerda.

**Imkoniyatlar:** xotira 🧠 · vazifalar ✅ · qaydlar 📝 · eslatmalar ⏰ (har kuni/haftada ham) ·
ob-havo 🌦 · valyuta kursi (Markaziy bank) 💵 · internetdan qidirish 🌐 · rasm, PDF va ovozli xabarlarni tushunish 🖼🎤

---

## 1-qadam. Gemini API kaliti (bepul)

1. [aistudio.google.com](https://aistudio.google.com) ga Google akkaunt bilan kiring.
2. **Get API key** → **Create API key** → kalitni nusxalang (`AIza...`).

> ⚠️ Bepul tarifda Google yuborgan xabarlaringizdan o'z mahsulotlarini yaxshilash uchun foydalanadi. Juda shaxsiy narsalarni yozmang.
> Kunlik limit bor (model bo'yicha farq qiladi, aniq raqamni AI Studio → Rate limits sahifasida ko'rasiz). Limit tugasa, bot o'zi keyingi bepul modelga o'tadi.

## 2-qadam. (Ixtiyoriy, lekin tavsiya) Tavily — internet qidiruvi uchun

Gemini'ning o'z Google qidiruvi bepul tarifda yo'q. Kalitsiz bot faqat Vikipediyadan qidiradi (ob-havo va valyuta kursi kalitsiz ham ishlaydi).
Yaxshi qidiruv uchun: [app.tavily.com](https://app.tavily.com) → ro'yxatdan o'ting (karta kerak emas, oyiga 1000 ta bepul so'rov) → kalitni nusxalang (`tvly-...`).

## 3-qadam. Cloudflare Worker yaratish

1. [dash.cloudflare.com](https://dash.cloudflare.com) da bepul ro'yxatdan o'ting.
2. **Workers & Pages** → **Create** → **Start with Hello World!** → nom bering (masalan `shaxsiy-agent`) → **Deploy**.
3. **Edit code** tugmasini bosing → chap tomondagi `worker.js` ichidagi hamma narsani o'chiring → shu papkadagi **`worker.js`** faylining to'liq matnini qo'ying → **Deploy**.

## 4-qadam. Ma'lumotlar ombori (KV)

1. Chap menyuda **Storage & Databases** → **KV** → **Create** → nom: `agent-db` → **Create**.
2. Worker'ingizga qayting → **Settings** → **Bindings** → **Add** → **KV namespace**
   - Variable name: **`DB`** (aynan shunday, katta harflarda)
   - KV namespace: `agent-db` → **Deploy/Save**.

## 5-qadam. Kalitlarni kiritish

Worker → **Settings** → **Variables and Secrets** → **Add**:

| Nomi | Turi | Qiymati |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **Secret** | @BotFather bergan token |
| `GEMINI_API_KEY` | **Secret** | 1-qadamdagi kalit |
| `TAVILY_API_KEY` | **Secret** | 2-qadamdagi kalit (ixtiyoriy) |
| `OWNER_NAME` | Text | Ismingiz (ixtiyoriy) |

`ALLOWED_USER_ID` ni hozircha qo'shmang — 7-qadamda bot uni o'zi aytadi.

## 6-qadam. Eslatmalar uchun cron

Worker → **Settings** → **Trigger Events** (yoki **Triggers**) → **Add** → **Cron Triggers** → **Cron expression**: `* * * * *` → **Add**.
(Bu bot har daqiqada eslatmalarni tekshirishini bildiradi.)

## 7-qadam. Ishga tushirish

1. Brauzerda oching: `https://shaxsiy-agent.<sizning-subdomeningiz>.workers.dev/setup`
   (aniq manzil Worker sahifasining yuqorisida ko'rinadi). **«✅ Tayyor!»** chiqishi kerak.
2. Telegram'da botingizga `/start` yozing — u **ID raqamingizni** aytadi.
3. Cloudflare'da **Variables and Secrets** → **Add** → `ALLOWED_USER_ID` (Text) = shu raqam → **Deploy**.
4. Botga yana yozing. Tayyor! 🎉 Endi bot faqat sizga javob beradi va noutbuk o'chiq bo'lsa ham ishlaydi.

---

## Misollar

- «Mening ismim Ali, ikki farzandim bor — eslab qol»
- «Ertaga soat 9 da shifokorga borishni eslat»
- «Har kuni 7:00 da sport qilishni eslatib tur»
- «Ro'yxatga qo'sh: non, sut olish» · «Bugun nima ishlarim bor?»
- «Dollar va rubl kursi qancha?» · «Ertaga Samarqandda ob-havo qanday?»
- 🎤 Ovozli xabar yuboring — tinglab javob beradi
- 🖼 Rasm yoki 📄 PDF (3 MB gacha) yuborib: «Shuni qisqacha tushuntir»

**Buyruqlar:** `/new` — yangi suhbat · `/tasks` · `/reminders` · `/memory` · `/help`

## Bepul limitlar haqida

| Xizmat | Bepul chegara | Shaxsiy foydalanish uchun |
|---|---|---|
| Cloudflare Workers | kuniga 100 000 so'rov | yetarli |
| Cloudflare KV | kuniga 1 000 yozish | ~300 ta xabar/kun |
| Gemini API | model bo'yicha kunlik limit | Flash-Lite modellarida bir necha yuz so'rov (har bir xabar 1–4 so'rov) |
| Tavily | oyiga 1 000 qidiruv | yetarli |

## Sozlamalar

| O'zgaruvchi | Ma'nosi | Standart |
|---|---|---|
| `TIMEZONE` | Vaqt zonasi | `Asia/Tashkent` |
| `GEMINI_MODELS` | Navbat bilan sinaladigan modellar (vergul bilan) | `gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash` |

## Muammolar

| Belgi | Yechim |
|---|---|
| `/setup` da «Sozlash tugallanmagan» | Ko'rsatilgan kalit yoki `DB` bog'lanishini qo'shing |
| Kalit qo'shildi, lekin bot uni «ko'rmayapti» | Worker → **Deployments**: eng yangi versiya ishga tushmagan bo'lishi mumkin. Uning **⋯ → Promote version** ni bosing |
| Telegram tokenini almashtirdingiz | `TELEGRAM_BOT_TOKEN` ni yangilab, `/setup` ni qayta oching |
| Bot javob bermaydi | `/setup` ni qayta oching; Worker → **Logs** da xatolarni ko'ring |
| «Bugungi bepul limit tugadi» | Ertagacha kuting (limit Tinch okeani vaqti bilan yarim tunda yangilanadi) |
| «GEMINI_API_KEY noto'g'ri» | Kalitni tekshiring; Gemini ba'zi davlatlarda ishlamaydi |
| «Gemini modeli topilmadi» | AI Studio'dagi model nomini `GEMINI_MODELS` ga yozing |
