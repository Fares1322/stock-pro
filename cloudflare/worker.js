/**
 * Stock Pro Telegram — secure one-time account linking.
 * Cloudflare secrets: BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, FIREBASE_SERVICE_ACCOUNT.
 */
const PROJECT_ID = "smart-shop-manager-91f19";
const FIREBASE_API_KEY = "AIzaSyBbz62UoHjbHUXhUHE0BhfU80zgmvtjjRY";
const ORIGINS = new Set(["https://stock-pro-95g.pages.dev", "https://fares1322.github.io"]);
function isAllowedOrigin(origin) {
  return ORIGINS.has(origin) || /^https:\/\/[a-z0-9-]+\.stock-pro-95g\.pages\.dev$/i.test(origin);
}
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_TTL = 5 * 60 * 1000;
let oauthToken = "";
let oauthUntil = 0;

function response(data, status = 200, origin = "") {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  if (isAllowedOrigin(origin)) Object.assign(headers, {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type, Cache-Control",
    "access-control-max-age": "600",
    "vary": "Origin"
  });
  return new Response(JSON.stringify(data), { status, headers });
}
function b64url(value) {
  const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(String(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function pemBytes(pem) {
  const raw = atob(String(pem).replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ""));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function hash(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}
function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, b => CODE_CHARS[b % CODE_CHARS.length]).join("");
}
function str(doc, key) {
  return doc?.fields?.[key]?.stringValue || "";
}
function time(doc, key) {
  return Date.parse(doc?.fields?.[key]?.timestampValue || "") || 0;
}
function fields(values) {
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = value instanceof Date ? { timestampValue: value.toISOString() } : { stringValue: String(value ?? "") };
  }
  return out;
}
const docName = path => "projects/" + PROJECT_ID + "/databases/(default)/documents/" + path;

async function accessToken(env) {
  if (oauthToken && Date.now() < oauthUntil) return oauthToken;
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error("service_account_missing");
  let sa;
  try { sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); } catch { throw new Error("service_account_invalid"); }
  if (!sa.client_email || !sa.private_key || !sa.token_uri) throw new Error("service_account_invalid");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." +
    b64url(JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: sa.token_uri,
      iat: now,
      exp: now + 3600
    }));
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const tokenResponse = await fetch(sa.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: unsigned + "." + b64url(new Uint8Array(signature))
    })
  });
  const tokenData = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokenData.access_token) throw new Error("google_oauth_failed");
  oauthToken = tokenData.access_token;
  oauthUntil = Date.now() + Math.max(60, Number(tokenData.expires_in || 3600) - 120) * 1000;
  return oauthToken;
}
async function getDoc(env, path) {
  const token = await accessToken(env);
  const r = await fetch("https://firestore.googleapis.com/v1/" + docName(path), {
    headers: { authorization: "Bearer " + token }
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("firestore_read_failed_" + r.status);
  return r.json();
}
async function commit(env, writes) {
  const token = await accessToken(env);
  const r = await fetch("https://firestore.googleapis.com/v1/projects/" + PROJECT_ID +
    "/databases/(default)/documents:commit", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ writes })
    });
  if (!r.ok) throw new Error("firestore_commit_failed_" + r.status);
  return r.json();
}
async function verifyIdToken(token) {
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FIREBASE_API_KEY, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idToken: token })
  });
  const data = await r.json().catch(() => ({}));
  const user = data.users?.[0];
  if (!r.ok || !user?.localId || user.disabled) throw new Error("unauthorized");
  return user.localId;
}
async function requestUid(request) {
  const match = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!match) throw new Error("unauthorized");
  return verifyIdToken(match[1]);
}
async function identity(env, uid) {
  const member = await getDoc(env, "employeeMemberships/" + uid);
  if (member) {
    const active = member.fields?.active?.booleanValue === true;
    const role = str(member, "role");
    const ownerUid = str(member, "ownerUid");
    const branchId = str(member, "branchId");
    if (!active || role !== "worker" || !ownerUid || !branchId) throw new Error("account_inactive");
    return { uid, role, ownerUid, branchId };
  }
  if (!(await getDoc(env, "users/" + uid))) throw new Error("account_not_found");
  return { uid, role: "manager", ownerUid: uid, branchId: "" };
}
async function linkStatus(env, uid) {
  const doc = await getDoc(env, "userTelegramLinks/" + uid);
  if (!doc) return "";
  const telegramId = str(doc, "telegramId");
  if (!telegramId) return "";
  const telegramDoc = await getDoc(env, "telegramUsers/" + telegramId);
  if (telegramDoc && str(telegramDoc, "uid") === uid) return telegramId;
  if (doc.updateTime) {
    try {
      await commit(env, [{
        delete: docName("userTelegramLinks/" + uid),
        currentDocument: { updateTime: doc.updateTime }
      }]);
    } catch (e) {
      console.warn("Stale Telegram link cleanup:", e.message);
    }
  }
  return "";
}
async function createCode(request, env) {
  const uid = await requestUid(request);
  const who = await identity(env, uid);
  if (await linkStatus(env, uid)) return response({ ok: true, linked: true }, 200, request.headers.get("origin"));
  const code = newCode();
  const digest = await hash(code);
  const expiresAt = new Date(Date.now() + CODE_TTL);
  await commit(env, [{
    update: {
      name: docName("telegramLinkCodes/" + digest),
      fields: fields({ uid, role: who.role, ownerUid: who.ownerUid, branchId: who.branchId, expiresAt, createdAt: new Date() })
    },
    currentDocument: { exists: false }
  }]);
  return response({ ok: true, linked: false, code, expiresAt: expiresAt.toISOString() }, 200, request.headers.get("origin"));
}

const EVENT_ACTIONS = new Set([
  "تسجيل عملية بيع", "إضافة منتج", "تعديل منتج", "حذف منتج",
  "تسجيل مشتريات", "حذف عملية شراء", "حذف فاتورة وإرجاع المخزون",
  "تسجيل مصروف", "حذف مصروف"
]);
function bool(doc, key) { return doc?.fields?.[key]?.booleanValue === true; }
function num(doc, key, fallback = 0) {
  const v = doc?.fields?.[key];
  if (!v) return fallback;
  const n = Number(v.integerValue ?? v.doubleValue ?? fallback);
  return Number.isFinite(n) ? n : fallback;
}
async function notifyEvent(request, env) {
  const uid = await requestUid(request);
  const who = await identity(env, uid);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new Error("invalid_payload");
  const branchId = String(body.branchId || "");
  const action = String(body.action || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(branchId) || !EVENT_ACTIONS.has(action))
    throw new Error("invalid_payload");
  if (who.role === "worker" && branchId !== who.branchId) throw new Error("branch_forbidden");
  const branchDoc = await getDoc(env, "users/" + who.ownerUid + "/branches/" + branchId);
  if (!branchDoc) throw new Error("branch_not_found");
  const branchName = str(branchDoc, "name") || branchId;
  let actor = "المدير";
  if (who.role === "worker") {
    const membership = await getDoc(env, "employeeMemberships/" + uid);
    actor = str(membership, "employeeName") || str(membership, "name") || "عامل";
  }
  const clean = value => String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").slice(0, 240);
  // Worker notifications never expose arbitrary client-supplied details.
  // This prevents accidental disclosure of amounts or financial fields to workers.
  const details = who.role === "manager" ? clean(body.details) : "";
  const isolate = value => "\u2068" + clean(value) + "\u2069";
  const actionLabels = {
    "تسجيل عملية بيع": "🛒 عملية بيع جديدة",
    "إضافة منتج": "📦 إضافة منتج جديدة",
    "تعديل منتج" : "✏️ تعديل منتج",
    "حذف منتج": "🗑️ حذف منتج",
    "تسجيل مشتريات": "🛍️ عملية شراء جديدة",
    "حذف عملية شراء": "🗑️ حذف عملية شراء",
    "حذف فاتورة وإرجاع المخزون": "↩️ حذف فاتورة وإرجاع المخزون",
    "تسجيل مصروف": "💸 مصروف جديد",
    "حذف مصروف": "🗑️ حذف مصروف"
  };
  const RLM = "\u200f";
  const message = "🔔 Stock Pro\n" +
    RLM + (actionLabels[action] || action) + RLM +
    (details ? "\n" + RLM + isolate(details) : "") +
    "\n" + RLM + "🏬 الفرع: " + isolate(branchName).slice(0, 100) +
    "\n" + RLM + "👤 المنفذ: " + isolate(actor).slice(0, 100) + RLM;
  const recipients = new Set();
  const ownerLink = await getDoc(env, "userTelegramLinks/" + who.ownerUid);
  const ownerChat = str(ownerLink, "telegramId");
  if (ownerChat) recipients.add(ownerChat);
  if (who.role === "worker") {
    const workerLink = await getDoc(env, "userTelegramLinks/" + uid);
    const workerChat = str(workerLink, "telegramId");
    if (workerChat) recipients.add(workerChat);
  }
  const results = await Promise.allSettled([...recipients].map(chatId => reply(env, chatId, message)));
  const sent = results.some(x => x.status === "fulfilled");
  const ids = Array.isArray(body.productIds)
    ? [...new Set(body.productIds.filter(x => typeof x === "string" && /^[A-Za-z0-9_-]{1,150}$/.test(x)))].slice(0, 20)
    : [];
  let stockAlerts = 0;
  for (const productId of ids) {
    const product = await getDoc(env, "users/" + who.ownerUid + "/branches/" + branchId + "/products/" + productId);
    if (!product) continue;
    const qty = num(product, "quantity");
    const min = num(product, "minStock", 5);
    const stateId = await hash(who.ownerUid + "|" + branchId + "|" + productId);
    const statePath = "telegramStockStates/" + stateId;
    const previous = await getDoc(env, statePath);
    const active = bool(previous, "active");
    if (qty > min) {
      if (active) await commit(env, [{ update: { name: docName(statePath), fields: {
        active: { booleanValue: false }, updatedAt: { timestampValue: new Date().toISOString() }
      } }, updateMask: { fieldPaths: ["active", "updatedAt"] } }]);
      continue;
    }
    if (active) continue;
    const stockMessage = (qty <= 0 ? "⛔ نفد المخزون" : "⚠️ مخزون منخفض") +
      "\n📦 " + isolate(str(product, "name") || productId) +
      "\nالمتبقي: " + isolate(qty) + " | الحد الأدنى: " + isolate(min) +
      "\n🏬 الفرع: " + isolate(branchName);
    const deliveries = await Promise.allSettled([...recipients].map(chatId => reply(env, chatId, stockMessage)));
    if (deliveries.some(x => x.status === "fulfilled")) {
      await commit(env, [{ update: { name: docName(statePath), fields: {
        active: { booleanValue: true }, updatedAt: { timestampValue: new Date().toISOString() }
      } }, updateMask: { fieldPaths: ["active", "updatedAt"] } }]);
      stockAlerts++;
    }
  }
  const deliveryErrors = results.filter(x => x.status === "rejected").map(x => String(x.reason?.message || "telegram_delivery_failed")).slice(0, 3);
  return { ok: true, sent, recipients: recipients.size, stockAlerts, deliveryErrors };
}

async function status(request, env) {
  const uid = await requestUid(request);
  const who = await identity(env, uid);
  const telegramId = await linkStatus(env, uid);
  return response({ ok: true, linked: !!telegramId, role: who.role }, 200, request.headers.get("origin"));
}
async function sendTelegram(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("bot_token_missing");
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  const data = await r.json();
  if (!r.ok || !data.ok) throw new Error("telegram_api_failed");
}
async function sendTelegramFile(env, method, chatId, filename, content, mimeType, caption = "") {
  if (!env.BOT_TOKEN) throw new Error("bot_token_missing");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  if (caption) form.set("caption", String(caption).slice(0, 900));
  const bytes = content instanceof Uint8Array ? content : new TextEncoder().encode(String(content));
  form.set(method === "sendPhoto" ? "photo" : "document", new Blob([bytes], { type: mimeType }), filename);
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, { method: "POST", body: form });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error("telegram_file_send_failed");
  return data;
}
function htmlEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
}
function formatLocalDate(value, withTime = true) {
  const date = value instanceof Date ? value : new Date(value || "");
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString("ar-DZ", {
    timeZone: "Africa/Algiers",
    year: "numeric", month: "2-digit", day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {})
  });
}
function money(value) {
  return (Number(value) || 0).toLocaleString("ar-DZ") + " دج";
}
async function makePdf(env, title, subtitle, headers, rows, summary = []) {
  if (!env.BROWSER || typeof env.BROWSER.quickAction !== "function")
    throw new Error("browser_binding_missing");
  const tableRows = rows.map((row, index) => "<tr>" +
    row.map(value => "<td>" + htmlEscape(value) + "</td>").join("") + "</tr>").join("");
  const cards = summary.map(item =>
    '<section class="stat"><div class="stat-label">' + htmlEscape(item.label) +
    '</div><div class="stat-value">' + htmlEscape(item.value) + '</div></section>'
  ).join("");
  const generatedAt = formatLocalDate(new Date());
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
    <style>
      @page{size:A4;margin:14mm 13mm 17mm;@bottom-center{content:"Stock Pro  •  صفحة " counter(page) " من " counter(pages);font:9px Tahoma,Arial;color:#8992a3}}
      *{box-sizing:border-box}
      body{font-family:"Noto Naskh Arabic","Noto Sans Arabic",Tahoma,Arial,sans-serif;direction:rtl;text-align:right;color:#182334;margin:0;font-size:11px}
      .brand{display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid #c49a42;padding:0 0 12px;margin-bottom:15px}
      .brand-name{font-size:12px;font-weight:700;color:#c49a42;letter-spacing:.4px}
      h1{font-size:23px;color:#132b46;margin:3px 0 4px}
      .sub{font-size:11px;color:#667085}
      .meta{margin:0 0 15px;color:#667085;font-size:10px}
      .stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 0 16px}
      .stat{border:1px solid #e2e7ef;border-top:3px solid #c49a42;border-radius:7px;padding:9px 8px;background:#f8fafc;break-inside:avoid}
      .stat-label{font-size:9px;color:#667085;margin-bottom:5px}
      .stat-value{font-size:13px;font-weight:700;color:#132b46}
      table{width:100%;border-collapse:collapse;table-layout:auto;font-size:10px}
      thead{display:table-header-group}
      tr{break-inside:avoid;page-break-inside:avoid}
      th{background:#132b46;color:#fff;font-weight:700}
      th,td{border:1px solid #d8dee8;padding:7px 6px;text-align:right;vertical-align:middle;overflow-wrap:anywhere}
      tbody tr:nth-child(even){background:#f3f6fa}
      tbody tr:nth-child(odd){background:#fff}
      .empty{color:#98a2b3}
      .endnote{margin-top:16px;padding:10px 12px;background:#f8fafc;border-right:3px solid #c49a42;color:#475467;font-size:10px;break-inside:avoid}
      footer{margin-top:18px;border-top:1px solid #d8dee8;padding-top:8px;text-align:center;color:#8992a3;font-size:9px}
    </style></head><body>
    <div class="brand"><div><div class="brand-name">STOCK PRO</div><h1>${htmlEscape(title)}</h1><div class="sub">نظام إدارة المحلات والمخزون</div></div><div class="brand-name">تقرير رسمي</div></div>
    <div class="meta">${htmlEscape(subtitle)} · تاريخ الإنشاء: ${htmlEscape(generatedAt)}</div>
    ${cards ? '<div class="stats">' + cards + '</div>' : ''}
    <table><thead><tr>${headers.map(h=>"<th>"+htmlEscape(h)+"</th>").join("")}</tr></thead><tbody>${tableRows}</tbody></table>
    <div class="endnote">تم إنشاء هذا التقرير تلقائياً بواسطة Stock Pro. الأرقام معروضة بالدينار الجزائري.</div>
    <footer>Stock Pro — إدارة أكثر وضوحاً لمتجرك</footer>
    </body></html>`;
  const result = await env.BROWSER.quickAction("pdf", { html });
  if (!result) throw new Error("pdf_render_empty_response");
  if (typeof result.ok !== "boolean" || typeof result.arrayBuffer !== "function")
    throw new Error("pdf_render_unexpected_response");
  if (!result.ok) {
    const detail = await result.text().catch(() => "");
    console.error("Browser Run PDF error", result.status, detail.slice(0, 1200));
    throw new Error("pdf_render_http_" + result.status);
  }
  const contentType = result.headers && result.headers.get("content-type") || "";
  if (contentType && !contentType.toLowerCase().includes("application/pdf")) {
    const detail = await result.text().catch(() => "");
    console.error("Browser Run returned non-PDF", contentType, detail.slice(0, 1200));
    throw new Error("pdf_render_not_pdf");
  }
  const bytes = new Uint8Array(await result.arrayBuffer());
  if (bytes.length < 500 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46)
    throw new Error("invalid_pdf_output");
  return bytes;
}
function imageBytes(dataUrl) {
  const match = String(dataUrl || "").match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const binary = atob(match[2]), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const ext = match[1].toLowerCase() === "jpg" ? "jpeg" : match[1].toLowerCase();
  return { bytes, mime: "image/" + ext, ext };
}
const reply = (env, chatId, text) => sendTelegram(env, "sendMessage", {
  chat_id: chatId, text: String(text).slice(0, 3500), disable_web_page_preview: true
});
function parseUpdate(update) {
  const m = update.message || update.edited_message;
  if (!m?.chat || !m?.from || !m?.text) return null;
  const parts = m.text.trim().split(/\s+/);
  if (!parts[0].startsWith("/")) return null;
  return { chatId: m.chat.id, telegramId: String(m.from.id), chatType: m.chat.type,
    command: parts[0].split("@")[0].slice(1).toLowerCase(), argument: parts.slice(1).join(" ").trim().toUpperCase() };
}
async function linkAccount(input, env) {
  if (input.chatType !== "private") return reply(env, input.chatId, "لأمان حسابك، نفّذ الربط في محادثة خاصة مع البوت.");
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(input.argument))
    return reply(env, input.chatId, "لربط حسابك، استخدم زر «ربط الآن مع Telegram» من إعدادات Stock Pro.");
  const digest = await hash(input.argument);
  const codeDoc = await getDoc(env, "telegramLinkCodes/" + digest);
  if (!codeDoc) return reply(env, input.chatId, "الرمز غير صحيح أو سبق استخدامه. أنشئ رمزاً جديداً من التطبيق.");
  if (!time(codeDoc, "expiresAt") || time(codeDoc, "expiresAt") < Date.now())
    return reply(env, input.chatId, "انتهت صلاحية الرمز. أنشئ رمزاً جديداً من إعدادات Stock Pro.");
  const uid = str(codeDoc, "uid");
  const who = await identity(env, uid);
  if (who.role !== str(codeDoc, "role") || who.ownerUid !== str(codeDoc, "ownerUid") || who.branchId !== str(codeDoc, "branchId"))
    return reply(env, input.chatId, "تغيّرت بيانات الحساب أو صلاحياته. أنشئ رمزاً جديداً.");
  if (await getDoc(env, "telegramUsers/" + input.telegramId))
    return reply(env, input.chatId, "حساب Telegram مرتبط مسبقاً بحساب Stock Pro آخر. استخدم /unlink أولاً.");
  if (await getDoc(env, "userTelegramLinks/" + uid))
    return reply(env, input.chatId, "حساب Stock Pro مرتبط مسبقاً بحساب Telegram آخر.");
  try {
    const linkedAt = new Date();
    await commit(env, [
      { delete: docName("telegramLinkCodes/" + digest), currentDocument: { updateTime: codeDoc.updateTime } },
      { update: { name: docName("telegramUsers/" + input.telegramId), fields: fields({ uid, linkedAt }) },
        currentDocument: { exists: false } },
      { update: { name: docName("userTelegramLinks/" + uid), fields: fields({ telegramId: input.telegramId, linkedAt }) },
        currentDocument: { exists: false } }
    ]);
  } catch (e) {
    console.warn("Link transaction rejected:", e.message);
    return reply(env, input.chatId, "تعذّر إتمام الربط. قد يكون الرمز استُخدم أو رُبط أحد الحسابين مسبقاً. افحص حالة الربط في التطبيق وأنشئ رمزاً جديداً عند الحاجة.");
  }
  return reply(env, input.chatId, "✅ تم ربط حسابك في Stock Pro بنجاح.\nاكتب /account للتأكد.\nأوامر بيانات المتجر ستُفعّل بعد اختبارات الصلاحيات.");
}
async function unlinkAccount(input, env) {
  if (input.chatType !== "private") return reply(env, input.chatId, "نفّذ هذا الأمر في محادثة خاصة مع البوت.");
  const doc = await getDoc(env, "telegramUsers/" + input.telegramId);
  if (!doc) return reply(env, input.chatId, "لا يوجد حساب Stock Pro مرتبط بهذا الحساب.");
  const uid = str(doc, "uid");
  const reverse = uid ? await getDoc(env, "userTelegramLinks/" + uid) : null;
  const writes = [];
  if (doc.updateTime) writes.push({ delete: docName("telegramUsers/" + input.telegramId), currentDocument: { updateTime: doc.updateTime } });
  if (reverse && str(reverse, "telegramId") === input.telegramId && reverse.updateTime)
    writes.push({ delete: docName("userTelegramLinks/" + uid), currentDocument: { updateTime: reverse.updateTime } });
  if (writes.length) await commit(env, writes);
  return reply(env, input.chatId, "تم إلغاء ربط حساب Telegram بحساب Stock Pro.");
}
async function account(input, env) {
  if (input.chatType !== "private") return reply(env, input.chatId, "اعرض حالة الربط في محادثة خاصة مع البوت.");
  const doc = await getDoc(env, "telegramUsers/" + input.telegramId);
  if (!doc) return reply(env, input.chatId, "هذا الحساب غير مرتبط. افتح Stock Pro ← الإعدادات ← ربط Telegram لإنشاء رمز.");
  try {
    const who = await identity(env, str(doc, "uid"));
    return reply(env, input.chatId, "✅ الحساب مرتبط بنجاح.\nنوع الحساب: " + (who.role === "manager" ? "مدير" : "عامل") + ".");
  } catch {
    return reply(env, input.chatId, "الربط موجود لكن حساب Stock Pro غير نشط أو لم يعد متاحاً. استخدم /unlink عند الحاجة.");
  }
}
function decodeValue(value) {
  if (!value || typeof value !== "object") return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  return null;
}
function decodeFields(raw) {
  const out = {};
  for (const [key, value] of Object.entries(raw || {})) out[key] = decodeValue(value);
  return out;
}
function docId(doc) { return String(doc?.name || "").split("/").pop() || ""; }
async function listDocs(env, collectionPath, pageSize = 100) {
  const token = await accessToken(env), all = [];
  let pageToken = "";
  do {
    const url = new URL("https://firestore.googleapis.com/v1/" + docName(collectionPath));
    url.searchParams.set("pageSize", String(pageSize));
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const r = await fetch(url.toString(), { headers: { authorization: "Bearer " + token } });
    if (!r.ok) throw new Error("firestore_list_failed_" + r.status);
    const data = await r.json();
    all.push(...(data.documents || []));
    pageToken = data.nextPageToken || "";
  } while (pageToken && all.length < 500);
  return all;
}
function workerCanReadProducts(who) {
  const p = who.permissions || {};
  return ["viewProducts", "createProducts", "editProducts", "deleteProducts", "adjustStock", "manageProducts"].some(k => p[k] === true);
}
async function linkedIdentity(input, env) {
  if (input.chatType !== "private") throw new Error("private_chat_required");
  const link = await getDoc(env, "telegramUsers/" + input.telegramId);
  if (!link) throw new Error("telegram_not_linked");
  const uid = str(link, "uid");
  if (!uid) throw new Error("telegram_not_linked");
  const who = await identity(env, uid);
  if (who.role === "worker") {
    const membership = await getDoc(env, "employeeMemberships/" + uid);
    who.permissions = decodeFields(membership?.fields?.permissions?.mapValue?.fields || {});
  } else who.permissions = {};
  return who;
}
function safeProductLine(p, branchName, command) {
  const qty = Number(p.quantity) || 0;
  const min = Number.isFinite(Number(p.minStock)) ? Number(p.minStock) : 5;
  const state = qty <= 0 ? "⛔ نفد المخزون" : qty <= min ? "⚠️ مخزون منخفض" : "✅ متوفر";
  const name = String(p.name || "منتج دون اسم").slice(0, 90);
  const branch = branchName ? " · " + String(branchName).slice(0, 45) : "";
  return command === "stock" ? "• " + name + branch + "\n  الكمية: " + qty + " | الحد الأدنى: " + min + "\n  " + state
    : "• " + name + branch + " — " + qty + " قطعة · " + state;
}
async function branchesCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role !== "manager") return reply(env, input.chatId, "🔒 أمر /branches متاح للمدير فقط.");
  const docs = await listDocs(env, "users/" + who.ownerUid + "/branches");
  if (!docs.length) return reply(env, input.chatId, "لا توجد فروع مسجلة حالياً.");
  const lines = docs.slice(0, 40).map(doc => {
    const f = decodeFields(doc.fields || {});
    return "• " + String(f.name || docId(doc)).slice(0, 80) + (f.active === false ? " — متوقف" : " — نشط");
  });
  return reply(env, input.chatId, "🏬 فروع متجرك (" + docs.length + "):\n" + lines.join("\n") + (docs.length > 40 ? "\n… تم عرض أول 40 فرعاً." : ""));
}
async function productsCommand(input, env, command) {
  const who = await linkedIdentity(input, env);
  if (who.role === "worker" && !workerCanReadProducts(who))
    return reply(env, input.chatId, "🔒 ليس لديك صلاحية عرض المنتجات والمخزون في Stock Pro.");
  let targets = [];
  if (who.role === "worker") {
    const branch = await getDoc(env, "users/" + who.ownerUid + "/branches/" + who.branchId);
    if (!branch) return reply(env, input.chatId, "تعذّر العثور على فرع حسابك. تواصل مع مدير المتجر.");
    const f = decodeFields(branch.fields || {});
    targets = [{ id: who.branchId, name: f.name || who.branchId }];
  } else {
    const branches = await listDocs(env, "users/" + who.ownerUid + "/branches");
    targets = branches.map(doc => {
      const f = decodeFields(doc.fields || {});
      return { id: docId(doc), name: f.name || docId(doc), active: f.active !== false };
    }).filter(b => b.active);
  }
  const groups = [];
  let total = 0;
  for (const branch of targets) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/products");
    const products = docs.map(doc => {
      const f = decodeFields(doc.fields || {});
      return { name: f.name, quantity: f.quantity, minStock: f.minStock, branchName: branch.name };
    }).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ar"));
    if (products.length) {
      groups.push({ name: branch.name, products });
      total += products.length;
    }
  }
  if (!total) return reply(env, input.chatId, "لا توجد منتجات مسجلة في النطاق المسموح لحسابك.");
  const title = command === "stock" ? "📦 حالة المخزون حسب الفروع" : "🧾 قائمة المنتجات حسب الفروع";
  let remaining = 20;
  const sections = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const products = group.products.slice(0, remaining);
    remaining -= products.length;
    sections.push("🏬 " + String(group.name).slice(0, 70) + " (" + group.products.length + ")\n" +
      products.map(p => safeProductLine(p, "", command)).join("\n"));
  }
  const shown = Math.min(total, 20);
  return reply(env, input.chatId, title + " (" + total + " منتج)\n\n" + sections.join("\n\n") +
    (total > shown ? "\n\n… تم عرض " + shown + " من أصل " + total + " منتجاً." : ""));
}
async function scopedBranches(who, env) {
  if (who.role === "worker") {
    const doc = await getDoc(env, "users/" + who.ownerUid + "/branches/" + who.branchId);
    if (!doc) return [];
    const f = decodeFields(doc.fields || {});
    return [{ id: who.branchId, name: f.name || who.branchId }];
  }
  const docs = await listDocs(env, "users/" + who.ownerUid + "/branches");
  return docs.map(doc => {
    const f = decodeFields(doc.fields || {});
    return { id: docId(doc), name: f.name || docId(doc), active: f.active !== false };
  }).filter(b => b.active);
}
async function expiredProductsData(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role === "worker" && !workerCanReadProducts(who))
    throw new Error("worker_products_forbidden");
  const branches = await scopedBranches(who, env);
  const today = localDateKey(new Date());
  const rows = [];
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/products");
    for (const doc of docs) {
      const p = decodeFields(doc.fields || {});
      const expiryDate = String(p.expiryDate || "");
      const quantity = Number(p.quantity) || 0;
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(expiryDate) || expiryDate >= today || quantity <= 0) continue;
      rows.push({ branch: branch.name, name: String(p.name || "منتج"), expiryDate, quantity });
    }
  }
  rows.sort((a,b) => a.expiryDate.localeCompare(b.expiryDate) || a.branch.localeCompare(b.branch,"ar") || a.name.localeCompare(b.name,"ar"));
  return { rows, today };
}
async function expiredProductsCommand(input, env) {
  const { rows, today } = await expiredProductsData(input, env);
  if (!rows.length) return reply(env, input.chatId, "✅ لا توجد منتجات منتهية الصلاحية بكمية متبقية حالياً.\\nتاريخ الفحص: " + today);
  const lines = rows.slice(0, 45).map((p,i) => (i+1) + ". " + p.name +
    "\\n🏬 " + p.branch + " · 📅 " + p.expiryDate + " · 📦 " + p.quantity + " قطعة");
  return reply(env, input.chatId, "⛔ المنتجات منتهية الصلاحية (" + rows.length + ")\\nتاريخ الفحص: " + today + "\\n\\n" +
    lines.join("\\n\\n") + (rows.length > 45 ? "\\n\\n… استخدم /expiry_pdf أو /expiry_png للتقرير الكامل." : ""));
}
function expiryReportHtml(rows, today) {
  const tableRows = rows.map((p,i) => "<tr><td>" + (i+1) + "</td><td>" + htmlEscape(p.name) +
    "</td><td>" + htmlEscape(p.branch) + "</td><td>" + htmlEscape(p.expiryDate) +
    "</td><td>" + htmlEscape(p.quantity) + "</td></tr>").join("");
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
    @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}
    body{font-family:"Noto Sans Arabic",Tahoma,Arial,sans-serif;color:#182334;margin:0;direction:rtl}
    header{border-bottom:4px solid #c49a42;padding:12px 4px 18px;margin-bottom:18px}
    .brand{font-size:13px;font-weight:bold;color:#c49a42;letter-spacing:1px}
    h1{font-size:28px;color:#132b46;margin:8px 0}.meta{color:#667085;font-size:13px}
    .summary{display:flex;gap:12px;margin:16px 0}.stat{border:1px solid #e2e7ef;border-right:4px solid #c49a42;border-radius:8px;padding:12px 18px;background:#f8fafc}
    .stat b{display:block;font-size:23px;color:#132b46}.stat span{font-size:11px;color:#667085}
    table{width:100%;border-collapse:collapse;font-size:13px}th{background:#132b46;color:white}
    th,td{border:1px solid #d8dee8;padding:10px;text-align:right}tr{break-inside:avoid}
    tbody tr:nth-child(even){background:#f3f6fa}footer{text-align:center;color:#8992a3;margin-top:20px;font-size:10px}
  </style></head><body><header><div class="brand">STOCK PRO</div><h1>تقرير المنتجات منتهية الصلاحية</h1>
  <div class="meta">تاريخ التقرير: ${htmlEscape(today)} · المنتجات ذات الكمية المتبقية فقط</div></header>
  <div class="summary"><div class="stat"><b>${rows.length}</b><span>عدد المنتجات</span></div>
  <div class="stat"><b>${rows.reduce((n,p)=>n+p.quantity,0)}</b><span>إجمالي القطع المنتهية</span></div></div>
  <table><thead><tr><th>#</th><th>اسم المنتج</th><th>الفرع</th><th>تاريخ الانتهاء</th><th>الكمية المتبقية</th></tr></thead>
  <tbody>${tableRows}</tbody></table><footer>Stock Pro — تقرير داخلي لإدارة المخزون</footer></body></html>`;
}
async function expiryFileCommand(input, env, format) {
  const { rows, today } = await expiredProductsData(input, env);
  if (!rows.length) return reply(env, input.chatId, "✅ لا توجد منتجات منتهية الصلاحية بكمية متبقية حالياً.");
  if (!env.BROWSER || typeof env.BROWSER.quickAction !== "function") throw new Error("browser_binding_missing");
  const html = expiryReportHtml(rows, today);
  const isPng = format === "png";
  const result = await env.BROWSER.quickAction(isPng ? "screenshot" : "pdf",
    isPng ? { html, screenshotOptions: { type: "png", fullPage: true }, viewport: { width: 1400, height: 1000 } } : { html });
  if (!result || !result.ok || typeof result.arrayBuffer !== "function") {
    const detail = result?.text ? await result.text().catch(()=>"") : "";
    throw new Error("expiry_render_failed_" + String(result?.status || detail || "unknown").slice(0,50));
  }
  const bytes = new Uint8Array(await result.arrayBuffer());
  return sendTelegramFile(env, "sendDocument", input.chatId,
    "StockPro-Expired-Products-" + today + (isPng ? ".png" : ".pdf"), bytes,
    isPng ? "image/png" : "application/pdf",
    isPng ? "🖼️ تقرير المنتجات منتهية الصلاحية — PNG" : "📄 تقرير المنتجات منتهية الصلاحية — PDF");
}

async function inventoryPdfCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role === "worker" && !workerCanReadProducts(who))
    return reply(env, input.chatId, "🔒 ليس لديك صلاحية عرض المنتجات والمخزون.");
  const branches = await scopedBranches(who, env);
  const rows = [];
  let totalQty = 0, lowCount = 0, outCount = 0;
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/products");
    for (const doc of docs) {
      const p = decodeFields(doc.fields || {});
      const qty = Number(p.quantity) || 0;
      const min = Number.isFinite(Number(p.minStock)) ? Number(p.minStock) : 5;
      totalQty += qty;
      if (qty <= 0) outCount++; else if (qty <= min) lowCount++;
      rows.push([branch.name, p.name || docId(doc), qty.toLocaleString("ar-DZ"), min.toLocaleString("ar-DZ"),
        qty <= 0 ? "نفد المخزون" : qty <= min ? "مخزون منخفض" : "متوفر"]);
    }
  }
  if (!rows.length) return reply(env, input.chatId, "لا توجد منتجات لإعداد التقرير.");
  rows.sort((a,b) => String(a[0]).localeCompare(String(b[0]), "ar") || String(a[1]).localeCompare(String(b[1]), "ar"));
  const summary = [
    { label: "إجمالي المنتجات", value: rows.length.toLocaleString("ar-DZ") },
    { label: "إجمالي القطع", value: totalQty.toLocaleString("ar-DZ") },
    { label: "مخزون منخفض", value: lowCount.toLocaleString("ar-DZ") },
    { label: "نفد المخزون", value: outCount.toLocaleString("ar-DZ") }
  ];
  const pdf = await makePdf(env, "تقرير المخزون", "تقرير حسب الفروع · " + rows.length + " منتج", ["الفرع","المنتج","الكمية","الحد الأدنى","الحالة"], rows, summary);
  return sendTelegramFile(env, "sendDocument", input.chatId, "StockPro-Inventory-" + localDateKey(new Date()) + ".pdf",
    pdf, "application/pdf", "📦 تقرير المخزون حسب الفروع");
}
async function salesPdfCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role !== "manager") return reply(env, input.chatId, "🔒 تقرير المبيعات متاح للمدير فقط.");
  const branches = await scopedBranches(who, env);
  const records = [];
  let totalSales = 0, totalUnits = 0;
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/sales");
    for (const doc of docs) {
      const s = decodeFields(doc.fields || {});
      const units = Array.isArray(s.items) ? s.items.reduce((n, item) => n + Math.max(0, Number(item.quantity) || 0), 0) : 0;
      const date = saleWhen(s);
      const total = Number(s.total) || 0;
      totalSales += total;
      totalUnits += units;
      records.push({ branch: branch.name, invoice: s.invoiceNo || docId(doc), date,
        worker: s.workerName || s.createdByName || "—", units, total });
    }
  }
  if (!records.length) return reply(env, input.chatId, "لا توجد مبيعات لإعداد التقرير.");
  records.sort((a,b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
  const rows = records.map(s => [s.branch, s.invoice, formatLocalDate(s.date), s.worker,
    s.units.toLocaleString("ar-DZ"), money(s.total)]);
  const summary = [
    { label: "عدد الفواتير", value: records.length.toLocaleString("ar-DZ") },
    { label: "القطع المباعة", value: totalUnits.toLocaleString("ar-DZ") },
    { label: "إجمالي المبيعات", value: money(totalSales) },
    { label: "متوسط الفاتورة", value: money(totalSales / records.length) }
  ];
  const pdf = await makePdf(env, "تقرير المبيعات", "جميع الفروع · " + records.length + " فاتورة", ["الفرع","رقم الفاتورة","التاريخ والوقت","العامل","القطع","إجمالي البيع"], rows, summary);
  return sendTelegramFile(env, "sendDocument", input.chatId, "StockPro-Sales-" + localDateKey(new Date()) + ".pdf",
    pdf, "application/pdf", "📊 تقرير المبيعات — المدير فقط");
}
function localDateKey(value) {
  const d = value instanceof Date ? value : new Date(value || 0);
  if (!Number.isFinite(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Algiers", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = type => parts.find(p => p.type === type)?.value || "";
  return get("year") + "-" + get("month") + "-" + get("day");
}
function saleWhen(sale) {
  const raw = sale.date || sale.createdAt || "";
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? d : null;
}
function saleUnits(sale) {
  return Array.isArray(sale.items) ? sale.items.reduce((n, item) => n + Math.max(0, Number(item.quantity) || 0), 0) : 0;
}
async function lowStockCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role === "worker" && !workerCanReadProducts(who))
    return reply(env, input.chatId, "🔒 ليس لديك صلاحية عرض المخزون.");
  const branches = await scopedBranches(who, env);
  const low = [];
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/products");
    for (const doc of docs) {
      const p = decodeFields(doc.fields || {});
      const qty = Number(p.quantity) || 0, min = Number.isFinite(Number(p.minStock)) ? Number(p.minStock) : 5;
      if (qty <= min) low.push({ branch: branch.name, name: p.name || docId(doc), qty, min });
    }
  }
  low.sort((a,b) => a.qty - b.qty || a.name.localeCompare(b.name, "ar"));
  if (!low.length) return reply(env, input.chatId, "✅ ممتاز! لا توجد منتجات منخفضة المخزون حالياً.");
  const lines = low.slice(0, 35).map((p,i) => (i+1)+". "+p.name+"\n   "+p.branch+" · المتبقي "+p.qty+" / الحد "+p.min+(p.qty<=0?" ⛔ نفد":" ⚠️ منخفض"));
  return reply(env, input.chatId, "⚠️ تنبيهات المخزون ("+low.length+" منتج)\n\n"+lines.join("\n")+(low.length>35?"\n… بقية المنتجات في تقرير PDF.":""));
}
async function collectManagerSales(who, env) {
  if (who.role !== "manager") throw new Error("manager_only");
  const branches = await scopedBranches(who, env);
  const all = [];
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/sales");
    for (const doc of docs) all.push({ ...decodeFields(doc.fields || {}), id: docId(doc), branchId: branch.id, branchName: branch.name });
  }
  return all;
}
async function salesSummaryCommand(input, env, period) {
  const who = await linkedIdentity(input, env);
  if (who.role !== "manager") return reply(env, input.chatId, "🔒 الملخصات المالية متاحة للمدير فقط.");
  const sales = await collectManagerSales(who, env);
  const today = localDateKey(new Date());
  const month = today.slice(0,7);
  const selected = sales.filter(s => {
    const d = saleWhen(s); if (!d) return false;
    const key = localDateKey(d);
    return period === "daily" ? key === today : key.slice(0,7) === month;
  });
  const total = selected.reduce((n,s) => n + (Number(s.total)||0), 0);
  const units = selected.reduce((n,s) => n + saleUnits(s), 0);
  const title = period === "daily" ? "📅 ملخص مبيعات اليوم" : "🗓️ ملخص مبيعات الشهر";
  const lines = [title, "الفترة: " + (period === "daily" ? today : month), "🧾 عدد الفواتير: " + selected.length,
    "📦 القطع المباعة: " + units, "💰 إجمالي المبيعات: " + total.toLocaleString("ar-DZ") + " دج"];
  if (selected.length) {
    const byBranch = new Map();
    for (const sale of selected) {
      const b = byBranch.get(sale.branchName) || { count:0, total:0 };
      b.count++; b.total += Number(sale.total)||0; byBranch.set(sale.branchName,b);
    }
    lines.push("", "🏬 حسب الفروع:");
    for (const [name,b] of byBranch) lines.push("• "+name+": "+b.count+" فاتورة · "+b.total.toLocaleString("ar-DZ")+" دج");
  } else lines.push("", "لا توجد مبيعات مسجلة في هذه الفترة.");
  return reply(env, input.chatId, lines.join("\n"));
}
async function invoicesCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role !== "manager") return reply(env, input.chatId, "🔒 أرشيف الفواتير متاح للمدير فقط.");
  const branches = await scopedBranches(who, env);
  const invoices = [];
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/sales");
    for (const doc of docs) {
      const sale = decodeFields(doc.fields || {});
      const rawDate = sale.date || sale.createdAt || "";
      const date = new Date(rawDate);
      invoices.push({
        invoiceNo: String(sale.invoiceNo || docId(doc)),
        date: Number.isFinite(date.getTime()) ? date : null,
        total: Number(sale.total) || 0,
        worker: String(sale.workerName || "—"),
        branch: branch.name,
        units: saleUnits(sale)
      });
    }
  }
  invoices.sort((a,b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
  if (!invoices.length) return reply(env, input.chatId, "لا توجد فواتير مسجلة حالياً.");
  const shown = invoices.slice(0, 12);
  const lines = shown.map((s,i) => {
    const date = s.date ? s.date.toLocaleString("ar-DZ", { timeZone: "Africa/Algiers", dateStyle: "short", timeStyle: "short" }) : "—";
    return (i+1) + ". " + s.invoiceNo + "\n" + "🏬 " + s.branch + " · 👤 " + s.worker + "\n" +
      "📅 " + date + " · 📦 " + s.units + " قطعة · 💰 " + s.total.toLocaleString("ar-DZ") + " دج";
  });
  return reply(env, input.chatId, "🧾 أحدث الفواتير (" + invoices.length + " إجمالاً)\n\n" + lines.join("\n\n") +
    (invoices.length > shown.length ? "\n\n… لعرض تقرير كامل استخدم /sales_pdf." : ""));
}
async function performanceCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role !== "manager") return reply(env, input.chatId, "🔒 أداء الفروع متاح للمدير فقط.");
  const branches = await scopedBranches(who, env);
  const rows = [];
  for (const branch of branches) {
    const docs = await listDocs(env, "users/" + who.ownerUid + "/branches/" + branch.id + "/sales");
    let total = 0, units = 0;
    for (const doc of docs) { const sale=decodeFields(doc.fields||{}); total += Number(sale.total)||0; units += saleUnits(sale); }
    rows.push({ name:branch.name, count:docs.length, units, total });
  }
  rows.sort((a,b)=>b.total-a.total);
  if (!rows.length) return reply(env,input.chatId,"لا توجد فروع نشطة لعرض أدائها.");
  const lines=rows.map((b,i)=>(i+1)+". "+b.name+"\n   "+b.count+" فاتورة · "+b.units+" قطعة · "+b.total.toLocaleString("ar-DZ")+" دج");
  return reply(env,input.chatId,"📊 أداء الفروع (إجمالي السجلات)\n\n"+lines.join("\n\n"));
}
async function insightsCommand(input, env) {
  const who = await linkedIdentity(input, env);
  if (who.role !== "manager") return reply(env,input.chatId,"🔒 التحليل متاح للمدير فقط.");
  const branches=await scopedBranches(who,env), sales=await collectManagerSales(who,env);
  const products=new Map(), low=[];
  for(const branch of branches){
    const docs=await listDocs(env,"users/"+who.ownerUid+"/branches/"+branch.id+"/products");
    for(const doc of docs){
      const p=decodeFields(doc.fields||{}), qty=Number(p.quantity)||0, min=Number.isFinite(Number(p.minStock))?Number(p.minStock):5;
      if(qty<=min) low.push({name:p.name||docId(doc),branch:branch.name,qty});
    }
  }
  for(const sale of sales) for(const item of (Array.isArray(sale.items)?sale.items:[])){
    const key=String(item.name||"منتج");
    products.set(key,(products.get(key)||0)+(Number(item.quantity)||0));
  }
  const top=[...products.entries()].sort((a,b)=>b[1]-a[1]).slice(0,5);
  const total=sales.reduce((n,s)=>n+(Number(s.total)||0),0);
  const lines=["🧠 تحليل Stock Pro للمتجر","🧾 إجمالي الفواتير المسجلة: "+sales.length,
    "💰 إجمالي المبيعات المسجلة: "+total.toLocaleString("ar-DZ")+" دج","⚠️ منتجات تحتاج متابعة: "+low.length];
  if(top.length) lines.push("","🏆 الأكثر بيعاً (حسب القطع):",...top.map((p,i)=>(i+1)+". "+p[0]+" — "+p[1]+" قطعة"));
  if(low.length) lines.push("","📦 أولوية إعادة التزويد:",...low.sort((a,b)=>a.qty-b.qty).slice(0,5).map(p=>"• "+p.name+" ("+p.branch+") — "+p.qty+" متبقي"));
  if(!sales.length) lines.push("","لا توجد بيانات مبيعات كافية بعد.");
  return reply(env,input.chatId,lines.join("\n"));
}
async function syncTelegramCommands(env) {
  const commands = [
    ["start","بدء الاستخدام"],["help","عرض قائمة الأوامر"],["account","حالة ربط الحساب"],
    ["branches","فروع المتجر (المدير)"],["products","قائمة المنتجات"],["stock","حالة المخزون"],
    ["lowstock","المنتجات المنخفضة"],["expiry","المنتجات منتهية الصلاحية"],["expiry_pdf","تقرير المنتهية PDF"],["expiry_png","صورة المنتهية PNG"],["inventory_pdf","تقرير المخزون PDF"],
    ["sales_pdf","تقرير المبيعات PDF (المدير)"],["daily","ملخص مبيعات اليوم (المدير)"],
    ["monthly","ملخص مبيعات الشهر (المدير)"],["invoices","أحدث الفواتير (المدير)"],["performance","أداء الفروع (المدير)"],
    ["insights","تحليل بيانات المتجر (المدير)"],["ask","اسأل مساعد Stock Pro"]
  ].map(([command,description])=>({command,description}));
  await sendTelegram(env,"setMyCommands",{commands});
}
async function askCommand(input,env) {
  const question=String(input.argument||"").toLocaleLowerCase("ar");
  if(!question) return reply(env,input.chatId,"اكتب سؤالك بعد الأمر، مثال:\n/ask ما المنتجات التي قاربت على النفاد؟");
  if(/مخزون|نفد|نافد|منخفض|تزويد|كمية|كميات/.test(question)) return lowStockCommand(input,env);
  if(/اليوم|يومية|نهار اليوم/.test(question)) return salesSummaryCommand(input,env,"daily");
  if(/الشهر|شهري|هذا الشهر/.test(question)) return salesSummaryCommand(input,env,"monthly");
  if(/فرع|الفروع|أداء/.test(question)) return performanceCommand(input,env);
  if(/أكثر|الاكثر|مبيع|تحليل|نصيحة|نصائح|أفضل منتج/.test(question)) return insightsCommand(input,env);
  return reply(env,input.chatId,"أستطيع تحليل بيانات متجرك. جرّب:\n• ما المنتجات المنخفضة؟\n• كم مبيعات اليوم؟\n• كم مبيعات هذا الشهر؟\n• ما أفضل فرع؟\n• ما المنتجات الأكثر مبيعاً؟");
}
function helpMessage() {
  return "🤖 أوامر Stock Pro | المساعد الذكي:\n/start — بدء الاستخدام\n/help — قائمة الأوامر\n/unlink — إلغاء الربط\n/account — حالة الربط\n/products — المنتجات حسب الفروع\n/stock — حالة المخزون\n/lowstock — المنتجات المنخفضة\n/expiry — المنتجات منتهية الصلاحية\n/expiry_pdf — تقرير المنتهية PDF\n/expiry_png — صورة المنتهية PNG\n/inventory_pdf — تقرير المخزون PDF\n/sales_pdf — تقرير المبيعات PDF (المدير)\n/daily — ملخص مبيعات اليوم (المدير)\n/monthly — ملخص مبيعات الشهر (المدير)\n/invoices — أحدث الفواتير (المدير)\n/performance — أداء الفروع (المدير)\n/insights — تحليل ذكي للمتجر (المدير)\n/ask سؤالك — اسأل المساعد\n/branches — قائمة الفروع (المدير).";
}

async function handleUpdate(update, env) {
  const input = parseUpdate(update);
  if (!input) return;
  if (input.command === "start") {
    try { await syncTelegramCommands(env); } catch (e) { console.warn("Telegram command menu sync:", e.message); }
    if (input.argument && /^[A-HJ-NP-Z2-9]{8}$/.test(input.argument)) {
      return linkAccount({ ...input, command: "link" }, env);
    }
    return reply(env, input.chatId,
    "👋 مرحباً بك في Stock Pro | المساعد الذكي!\n\nلربط حسابك، افتح Stock Pro ← الإعدادات ← ربط Telegram واضغط «ربط الآن مع Telegram»، ثم اضغط Start هنا.\nاكتب /help لعرض الأوامر.");
  }
  if (input.command === "help") {
    try { await syncTelegramCommands(env); } catch (e) { console.warn("Telegram command menu sync:", e.message); }
    return reply(env, input.chatId, helpMessage());
  }
  if (input.command === "ask") {
    try { return await askCommand(input,env); } catch (e) { console.error("Telegram ask:",e.message); return reply(env,input.chatId,"تعذّر تحليل السؤال. جرّب /daily أو /lowstock."); }
  }
    if (input.command === "unlink") return unlinkAccount(input, env);
  if (input.command === "account") return account(input, env);
  if (input.command === "lowstock") {
    try { return await lowStockCommand(input, env); }
    catch (e) { console.error("Telegram low stock:", e.message); return reply(env,input.chatId,"تعذّر جلب تنبيهات المخزون."); }
  }
  if (["daily","monthly"].includes(input.command)) {
    try { return await salesSummaryCommand(input,env,input.command); }
    catch (e) { console.error("Telegram sales summary:",e.message); return reply(env,input.chatId,e.message==="manager_only"?"🔒 هذا الأمر متاح للمدير فقط.":"تعذّر إعداد الملخص."); }
  }
  if (input.command === "invoices") {
    try { return await invoicesCommand(input,env); }
    catch (e) { console.error("Telegram invoices:",e.message); return reply(env,input.chatId,e.message==="manager_only"?"🔒 أرشيف الفواتير متاح للمدير فقط.":"تعذّر جلب أرشيف الفواتير."); }
  }
  if (input.command === "performance") {
    try { return await performanceCommand(input,env); }
    catch (e) { console.error("Telegram performance:",e.message); return reply(env,input.chatId,e.message==="manager_only"?"🔒 هذا الأمر متاح للمدير فقط.":"تعذّر إعداد تقرير الأداء."); }
  }
  if (input.command === "insights") {
    try { return await insightsCommand(input,env); }
    catch (e) { console.error("Telegram insights:",e.message); return reply(env,input.chatId,e.message==="manager_only"?"🔒 هذا الأمر متاح للمدير فقط.":"تعذّر تحليل بيانات المتجر."); }
  }
  if (input.command === "expiry") {
    try { return await expiredProductsCommand(input, env); }
    catch (e) { console.error("Telegram expired products:", e.stack || e.message); return reply(env,input.chatId,e.message==="worker_products_forbidden"?"🔒 ليس لديك صلاحية عرض المنتجات.":"تعذّر جلب المنتجات منتهية الصلاحية."); }
  }
  if (["expiry_pdf","expiry_png"].includes(input.command)) {
    try { return await expiryFileCommand(input, env, input.command === "expiry_png" ? "png" : "pdf"); }
    catch (e) { console.error("Telegram expiry report:", e.stack || e.message); return reply(env,input.chatId,"تعذّر إنشاء تقرير انتهاء الصلاحية (" + String(e.message || "unknown").slice(0,80) + ")."); }
  }
  if (input.command === "inventory_pdf") {
    try { return await inventoryPdfCommand(input, env); }
    catch (e) { console.error("Telegram inventory PDF:", e.stack || e.message); return reply(env, input.chatId, "تعذّر إنشاء PDF المخزون (" + String(e.message || "unknown").slice(0,80) + ")."); }
  }
  if (input.command === "sales_pdf") {
    try { return await salesPdfCommand(input, env); }
    catch (e) { console.error("Telegram sales PDF:", e.stack || e.message); return reply(env, input.chatId, "تعذّر إنشاء PDF المبيعات (" + String(e.message || "unknown").slice(0,80) + ")."); }
  }
  if (["branches", "products", "stock"].includes(input.command)) {
    try {
      return await (input.command === "branches" ? branchesCommand(input, env) : productsCommand(input, env, input.command));
    } catch (e) {
      const message = {
        private_chat_required: "اعرض بيانات المتجر في محادثة خاصة مع البوت.",
        telegram_not_linked: "هذا الحساب غير مرتبط. افتح Stock Pro ← الإعدادات ← ربط Telegram واضغط «ربط الآن مع Telegram».",
        account_inactive: "حسابك في Stock Pro غير نشط. تواصل مع مدير المتجر.",
        account_not_found: "تعذّر العثور على حساب Stock Pro المرتبط."
      }[e.message];
      if (!message) throw e;
      return reply(env, input.chatId, message);
    }
  }
  const later = "هذا الأمر لم يُفعّل بعد. سيتم تفعيله بعد استكمال اختبارات الصلاحيات.";
  if (["sales", "reports", "alerts", "settings"].includes(input.command))
    return reply(env, input.chatId, later);
  return reply(env, input.chatId, "الأمر غير معروف. اكتب /help.");
}


async function scheduledExpiryAlerts(env) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Algiers", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const users = await listDocs(env, "users", 100);
  const memberships = await listDocs(env, "employeeMemberships", 100);
  let scanned = 0, sent = 0;
  for (const userDoc of users) {
    const ownerUid = docId(userDoc);
    const branches = await listDocs(env, "users/" + ownerUid + "/branches", 100);
    const managerLink = await getDoc(env, "userTelegramLinks/" + ownerUid);
    const managerChat = str(managerLink, "telegramId");
    for (const branchDoc of branches) {
      const branchId = docId(branchDoc), branchName = str(branchDoc, "name") || branchId;
      const products = await listDocs(env, "users/" + ownerUid + "/branches/" + branchId + "/products", 100);
      const workers = memberships.filter(m => str(m, "ownerUid") === ownerUid && str(m, "branchId") === branchId && bool(m, "active"));
      const workerChats = [];
      for (const worker of workers) {
        const workerUid = docId(worker);
        const link = await getDoc(env, "userTelegramLinks/" + workerUid);
        const chat = str(link, "telegramId");
        if (chat) workerChats.push(chat);
      }
      const recipients = [...new Set([managerChat, ...workerChats].filter(Boolean))];
      if (!recipients.length) continue;
      for (const productDoc of products) {
        const p = decodeFields(productDoc.fields || {});
        const expiryDate = String(p.expiryDate || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || expiryDate >= today || Number(p.quantity) <= 0) continue;
        scanned++;
        const marker = String(p.expiryAlertSentFor || "");
        if (marker === expiryDate) continue;
        const message = "⏳ تنبيه انتهاء صلاحية — Stock Pro\n📦 المنتج: " + String(p.name || "منتج").slice(0, 100) +
          "\n🏬 الفرع: " + String(branchName).slice(0, 80) +
          "\n📅 تاريخ الانتهاء: " + expiryDate +
          "\n📦 الكمية المتبقية: " + Number(p.quantity) +
          "\n⛔ أوقف البيع وقم بمعالجة الكمية المتبقية.";
        const results = await Promise.allSettled(recipients.map(chatId => reply(env, chatId, message)));
        if (!results.some(x => x.status === "fulfilled")) continue;
        await commit(env, [{
          update: { name: docName("users/" + ownerUid + "/branches/" + branchId + "/products/" + docId(productDoc)), fields: { expiryAlertSentFor: { stringValue: expiryDate } } },
          updateMask: { fieldPaths: ["expiryAlertSentFor"] }
        }]);
        sent++;
      }
    }
  }
  console.log("Expiry alerts:", { today, scanned, sent });
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(scheduledExpiryAlerts(env).catch(e => console.error("Scheduled expiry alerts failed:", e.message)));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin") || "";
    if (url.pathname.startsWith("/api/telegram/")) {
      if (origin && !isAllowedOrigin(origin)) return response({ ok: false, error: "origin_not_allowed" }, 403);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
        ...(isAllowedOrigin(origin) ? {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type, Cache-Control",
          "access-control-max-age": "600", "vary": "Origin"
        } : {})
      }});
      try {
        if (url.pathname === "/api/telegram/link-code" && request.method === "POST") return await createCode(request, env);
        if (url.pathname === "/api/telegram/status" && request.method === "GET") return await status(request, env);
        if (url.pathname === "/api/telegram/notify" && request.method === "POST") {
          const result = await notifyEvent(request, env);
          return response(result, 200, origin);
        }
        return response({ ok: false, error: "not_found" }, 404, origin);
      } catch (e) {
        const code = ["unauthorized", "account_inactive", "account_not_found", "invalid_payload", "branch_forbidden", "branch_not_found"].includes(e.message) ? e.message : "request_failed";
        const statusCode = code === "unauthorized" ? 401 : ["account_inactive", "branch_forbidden"].includes(code) ? 403 : ["account_not_found", "branch_not_found"].includes(code) ? 404 : code === "invalid_payload" ? 400 : 500;
        console.error("Telegram link API:", e.message);
        return response({ ok: false, error: code }, statusCode, origin);
      }
    }
    if (request.method === "GET" && url.pathname === "/health")
      return response({ ok: true, service: "stock-pro-telegram", phase: 4 });
    if (request.method !== "POST" || url.pathname !== "/telegram/webhook")
      return response({ ok: false, error: "not_found" }, 404);
    if (!env.TELEGRAM_WEBHOOK_SECRET ||
        request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET)
      return response({ ok: false, error: "unauthorized" }, 401);
    let update;
    try { update = await request.json(); } catch { return response({ ok: false, error: "invalid_json" }, 400); }
    try { await handleUpdate(update, env); return response({ ok: true }); }
    catch (e) {
      console.error("Telegram webhook:", e.message);
      return response({ ok: false, error: "processing_failed" }, 500);
    }
  }
};