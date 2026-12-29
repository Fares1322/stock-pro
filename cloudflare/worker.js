/**
 * Stock Pro Telegram Bot — Phase 1 webhook foundation
 * Deploy as a separate Cloudflare Worker named stock-pro-telegram.
 * Required Worker secrets:
 *   BOT_TOKEN
 *   TELEGRAM_WEBHOOK_SECRET
 */
const MAX_TEXT = 3500;
const COMMANDS = [
  ["start", "بدء استخدام البوت"],
  ["help", "المساعدة والأوامر"],
  ["link", "ربط حساب Stock Pro"],
  ["unlink", "إلغاء ربط الحساب"],
  ["account", "معلومات الحساب"],
  ["branches", "عرض الفروع"],
  ["products", "عرض المنتجات"],
  ["stock", "حالة المخزون"],
  ["sales", "إحصائيات المبيعات"],
  ["invoices", "آخر الفواتير"],
  ["reports", "التقارير"],
  ["alerts", "التنبيهات"],
  ["settings", "الإعدادات"]
];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

async function telegram(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN secret is missing");
  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram API request failed");
  return result;
}

async function reply(env, chatId, text) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text: String(text).slice(0, MAX_TEXT),
    disable_web_page_preview: true
  });
}

function commandText(update) {
  const message = update.message || update.edited_message;
  if (!message || !message.chat || !message.text) return null;
  const text = message.text.trim();
  if (!text.startsWith("/")) return null;
  return { chatId: message.chat.id, command: text.split(/\s+/)[0].split("@")[0].slice(1).toLowerCase() };
}

function helpText() {
  return [
    "🤖 أوامر Stock Pro:",
    "/start — بدء الاستخدام",
    "/help — المساعدة",
    "/link — ربط حساب Stock Pro",
    "/unlink — إلغاء الربط",
    "/account — معلومات الحساب",
    "/branches — الفروع",
    "/products — المنتجات",
    "/stock — المخزون",
    "/sales — المبيعات",
    "/invoices — آخر الفواتير",
    "/reports — التقارير",
    "/alerts — التنبيهات",
    "/settings — الإعدادات",
    "",
    "🔐 لا ترسل كلمة المرور أو رموز التحقق في المحادثة."
  ].join("\n");
}

async function handleUpdate(update, env) {
  const input = commandText(update);
  if (!input) return;
  const { chatId, command } = input;
  if (command === "start") {
    return reply(env, chatId, [
      "👋 مرحباً بك في Stock Pro | المساعد الذكي!",
      "",
      "مساعدك لمتابعة المخزون والفروع والمبيعات والتقارير.",
      "",
      "📦 المنتجات والمخزون",
      "🏬 الفروع والعمال",
      "📊 المبيعات والفواتير",
      "🔔 التنبيهات والتقارير",
      "",
      "🔐 ربط الحساب والوظائف المتصلة ببيانات متجرك ستُفعّل بعد إكمال إعداد الربط الآمن.",
      "اكتب /help لعرض الأوامر."
    ].join("\n"));
  }
  if (command === "help") return reply(env, chatId, helpText());

  const pending = {
    link: "ميزة ربط الحساب لم تُفعّل بعد. لا ترسل كلمة المرور أو رمز Firebase هنا. سنفعّل الربط برمز مؤقت من داخل حساب Stock Pro.",
    unlink: "لا يوجد إجراء إلغاء ربط متاح حالياً؛ ميزة الربط لم تُفعّل بعد.",
    account: "ميزة عرض الحساب المرتبط ستتوفر بعد تنفيذ الربط الآمن.",
    branches: "اعرض الفروع بعد ربط حساب Stock Pro وتفعيل التحقق من الصلاحيات.",
    products: "استعلام المنتجات سيتوفر بعد ربط الحساب والتحقق من صلاحيات الفرع.",
    stock: "استعلام المخزون سيتوفر بعد ربط الحساب والتحقق من صلاحيات الفرع.",
    sales: "إحصائيات المبيعات ستتوفر بعد ربط الحساب والتحقق من الصلاحيات.",
    invoices: "عرض الفواتير سيتوفر بعد ربط الحساب والتحقق من الصلاحيات.",
    reports: "التقارير ستتوفر بعد ربط الحساب والتحقق من الصلاحيات.",
    alerts: "إعداد التنبيهات سيتوفر بعد إكمال ربط الحساب.",
    settings: "إعدادات البوت ستتوفر بعد ربط الحساب."
  };
  return reply(env, chatId, pending[command] || "الأمر غير معروف. اكتب /help لعرض الأوامر المتاحة.");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "stock-pro-telegram", phase: 1 });
    }
    if (request.method !== "POST" || url.pathname !== "/telegram/webhook") {
      return json({ ok: false, error: "not_found" }, 404);
    }
    const expected = env.TELEGRAM_WEBHOOK_SECRET;
    const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!expected || !received || received !== expected) {
      return json({ ok: false, error: "unauthorized" }, 401);
    }
    let update;
    try {
      update = await request.json();
    } catch {
      return json({ ok: false, error: "invalid_json" }, 400);
    }
    try {
      await handleUpdate(update, env);
      return json({ ok: true });
    } catch (error) {
      console.error("Stock Pro Telegram webhook error:", error && error.message ? error.message : "unknown");
      return json({ ok: false, error: "processing_failed" }, 500);
    }
  }
};
