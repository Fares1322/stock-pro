// الخصائص: BOT_TOKEN و OWNER_UID و CHAT_ID (أكثر من رقم بفواصل)
const PROJECT = 'smart-shop-manager-91f19';
const TZ = 'Africa/Algiers';
const DB = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/';
const ALLOWED_ACTIONS = [
  'تسجيل عملية بيع', 'إضافة منتج', 'تعديل منتج', 'حذف منتج',
  'تسجيل مشتريات', 'حذف عملية شراء', 'حذف فاتورة وإرجاع المخزون',
  'تسجيل مصروف', 'حذف مصروف'
];
function props() { return PropertiesService.getScriptProperties(); }
function bot(method, payload) {
  return UrlFetchApp.fetch('https://api.telegram.org/bot' + props().getProperty('BOT_TOKEN') + '/' + method,
    { method: 'post', payload: payload || {}, muteHttpExceptions: true });
}
function send(text) {
  let ok = false;
  String(props().getProperty('CHAT_ID') || '').split(',').map(function (id) { return id.trim(); }).filter(Boolean).forEach(function (id) {
    const r = bot('sendMessage', { chat_id: id, text: String(text).slice(0, 3900) });
    console.log(r.getResponseCode() + ' ' + id);
    if (r.getResponseCode() === 200) ok = true;
  });
  return ok;
}
function testTelegram() { send('تجربة Stock Pro ✅'); }
function read(path, token) {
  try {
    const r = UrlFetchApp.fetch(DB + path, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()).fields || {} : null;
  } catch (e) { console.log('Firestore read failed: ' + e); return null; }
}
function str(f, k) { return f && f[k] ? f[k].stringValue : ''; }

function doPost(e) {
  let lock = null;
  try {
    if (!e || !e.postData || !e.postData.contents || e.postData.contents.length > 12000) {
      return ContentService.createTextOutput('invalid request');
    }
    const d = JSON.parse(e.postData.contents);
    const owner = props().getProperty('OWNER_UID');
    if (!owner || !d || typeof d.idToken !== 'string' || d.idToken.length > 6000 ||
        typeof d.branchId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(d.branchId) ||
        ALLOWED_ACTIONS.indexOf(String(d.action || '')) < 0) {
      return ContentService.createTextOutput('invalid payload');
    }
    d.details = String(d.details || '').slice(0, 400);
    d.who = String(d.who || '').slice(0, 80);
    d.productIds = Array.isArray(d.productIds)
      ? d.productIds.filter(function (id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(id); }).slice(0, 30)
      : [];
    lock = LockService.getScriptLock();
    lock.waitLock(20000);
    const root = 'users/' + owner + '/branches/' + encodeURIComponent(d.branchId);
    const branchFields = read(root, d.idToken); // Firestore يتحقق من صلاحية المدير أو العامل للفرع
    if (branchFields) notify(d, props(), owner, root, str(branchFields, 'name'));
  } catch (err) {
    console.log('Stock Pro notification request rejected: ' + err);
  } finally {
    if (lock) lock.releaseLock();
  }
  return ContentService.createTextOutput('ok');
}

function notify(d, p, owner, root, branch) {
  // قراءة هوية المرسل من Firebase ID token بعد نجاح قراءة الفرع باستخدام الرمز نفسه.
  const part = d.idToken.split('.')[1];
  const decoded = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(part + '==='.slice((part.length + 3) % 4))).getDataAsString());
  const uid = decoded.user_id || decoded.sub || '';
  let who = 'المدير';
  if (uid !== owner) {
    const m = read('employeeMemberships/' + encodeURIComponent(uid), d.idToken);
    who = str(m, 'employeeName') || str(m, 'name') || d.who || 'عامل';
  }
  const head = '\n🏬 ' + branch + ' · 👤 ' + who;
  if (d.action) {
    const cache = CacheService.getScriptCache();
    const key = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5,
      JSON.stringify([d.branchId, d.action, d.details]), Utilities.Charset.UTF_8));
    if (!cache.get(key)) {
      cache.put(key, '1', 60);
      const x = String(d.details).split(' · ');
      if (d.action === 'تسجيل عملية بيع') p.setProperty('s_' + x[0], JSON.stringify({ b: branch, t: Number(x[1]) || 0 }));
      if (d.action.indexOf('حذف فاتورة') === 0) p.deleteProperty('s_' + x[0]);
      const bill = d.action === 'تسجيل عملية بيع' && invoice(root, d.idToken, x[0], head);
      send(bill || '🔔 ' + d.action + '\n' + d.details + head);
    }
  }
  d.productIds.forEach(function (id) {
    const f = read(root + '/products/' + encodeURIComponent(id), d.idToken);
    if (!f) return;
    const num = function (v, def) { return v ? Number(v.integerValue || v.doubleValue || 0) : def; };
    const qty = num(f.quantity, 0), min = num(f.minStock, 5);
    const k = 'low_' + d.branchId + '_' + id, last = p.getProperty(k);
    if (qty > min) { p.deleteProperty(k); return; }
    if (last !== null && qty <= Number(last) && !(qty <= 0 && Number(last) > 0)) return;
    const title = qty <= 0 ? '⛔ نفد المخزون: ' : '⚠️ مخزون منخفض: ';
    if (send(title + str(f, 'name') + '\nالمتبقي: ' + qty + head)) p.setProperty(k, String(qty));
  });
}

// رسالة البيع على شكل فاتورة، من سجل البيع المحفوظ
function invoice(root, token, no, head) {
  const r = UrlFetchApp.fetch(DB + root + ':runQuery', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'sales' }], limit: 1,
      where: { fieldFilter: { field: { fieldPath: 'invoiceNo' }, op: 'EQUAL', value: { stringValue: no } } } } })
  });
  if (r.getResponseCode() !== 200) return null;
  const results = JSON.parse(r.getContentText());
  const doc = results.length && results[0].document;
  if (!doc) return null;
  const f = doc.fields;
  const n = function (v) { return v ? Number(v.integerValue || v.doubleValue || 0) : 0; };
  const money = function (v) { return (Math.round(v * 100) / 100) + ' دج'; };
  const items = f.items && f.items.arrayValue && f.items.arrayValue.values || [];
  let pieces = 0;
  const lines = items.map(function (v, i) {
    const it = v.mapValue.fields, q = n(it.quantity), price = n(it.sellPrice);
    pieces += q;
    return (i + 1) + '. ' + str(it, 'name') + '\n      ' + q + ' × ' + money(price) + ' = ' + money(q * price);
  });
  if (lines.length > 35) lines.splice(35, lines.length, '… و ' + (lines.length - 35) + ' أصناف أخرى');
  const bar = '\n━━━━━━━━━━━━\n';
  return '🧾 فاتورة بيع\nرقم: ' + no + '\n📅 ' + Utilities.formatDate(new Date(str(f, 'date')), TZ, 'dd/MM/yyyy - HH:mm') +
    head + bar + lines.join('\n') + bar + 'عدد القطع: ' + pieces + '\n💰 المجموع: ' + money(n(f.total));
}

function dailySummary() {
  const p = props(), all = p.getProperties(), sum = {};
  Object.keys(all).filter(function (k) { return k.indexOf('s_') === 0; }).forEach(function (k) {
    const s = JSON.parse(all[k]), b = sum[s.b] || (sum[s.b] = { n: 0, t: 0 });
    b.n++; b.t += s.t; p.deleteProperty(k);
  });
  const lines = Object.keys(sum).map(function (n) { return '🏬 ' + n + ': ' + sum[n].n + ' فاتورة، المجموع ' + sum[n].t; });
  send('📊 ملخص المبيعات\n' + (lines.join('\n') || 'لا توجد مبيعات'));
}
// شغّلها مرة واحدة لتفعيل الملخص اليومي على 22:00
function setupDaily() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailySummary').timeBased().everyDays(1).atHour(22).inTimezone(TZ).create();
}
// لمعرفة رقم المجموعة: أضف البوت إليها، أرسل فيها /start ثم شغّل هذه
function showChats() {
  JSON.parse(bot('getUpdates').getContentText()).result.forEach(function (u) {
    const c = (u.message || u.my_chat_member || {}).chat;
    if (c) console.log(c.id + ' ' + (c.title || c.first_name));
  });
}