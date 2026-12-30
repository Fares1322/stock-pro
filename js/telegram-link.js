/**
 * Stock Pro — Telegram account linking UI.
 * The Worker verifies Firebase ID tokens; no service secrets are stored here.
 */
const TelegramLink = {
  workerUrl: "https://stock-pro-telegram.abdotlt33.workers.dev",

  async request(path, method) {
    const user = auth.currentUser;
    if (!user) throw new Error("يرجى تسجيل الدخول مجدداً.");
    const token = await user.getIdToken();
    const result = await fetch(this.workerUrl + path, {
      method: method || "GET",
      cache: "no-store",
      headers: { Authorization: "Bearer " + token, "Cache-Control": "no-cache" }
    });
    const data = await result.json().catch(() => ({}));
    if (!result.ok || !data.ok) {
      const messages = {
        unauthorized: "انتهت جلسة الدخول. سجّل الدخول مجدداً.",
        account_inactive: "حساب العامل غير نشط أو لم تعد عضويته صالحة.",
        account_not_found: "لم يتم العثور على حساب Stock Pro صالح."
      };
      throw new Error(messages[data.error] || "تعذّر الاتصال بخدمة Telegram. حاول لاحقاً.");
    }
    return data;
  },

  setStatus(message, isError) {
    const el = document.getElementById("telegram-link-status");
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("text-danger", !!isError);
  },

  async load() {
    const codeBox = document.getElementById("telegram-link-code-wrap");
    const makeButton = document.getElementById("telegram-link-generate");
    if (codeBox) codeBox.style.display = "none";
    if (Auth.role === "worker" && !Auth.currentUser) return;
    this.setStatus("جارٍ التحقق من حالة الربط...", false);
    try {
      const data = await this.request("/api/telegram/status", "GET");
      if (data.linked) {
        this.setStatus("✅ حساب Telegram مرتبط بهذا الحساب. يمكنك إلغاء الربط بإرسال /unlink إلى البوت.", false);
        if (makeButton) makeButton.disabled = true;
      } else {
        this.setStatus("غير مرتبط حالياً. أنشئ رمزاً مؤقتاً ثم أرسله إلى البوت.", false);
        if (makeButton) makeButton.disabled = false;
      }
    } catch (error) {
      this.setStatus(error.message, true);
      if (makeButton) makeButton.disabled = false;
    }
  },

  async generate() {
    const button = document.getElementById("telegram-link-generate");
    const wrap = document.getElementById("telegram-link-code-wrap");
    const codeEl = document.getElementById("telegram-link-code");
    const expiresEl = document.getElementById("telegram-link-expires");
    if (button) button.disabled = true;
    this.setStatus("جارٍ إنشاء رمز آمن...", false);
    if (wrap) wrap.style.display = "none";
    try {
      const data = await this.request("/api/telegram/link-code", "POST");
      if (data.linked) {
        this.setStatus("هذا الحساب مرتبط بالفعل بحساب Telegram.", false);
        if (button) button.disabled = true;
        return;
      }
      if (codeEl) codeEl.textContent = data.code;
      const commandEl = document.getElementById("telegram-link-command");
      if (commandEl) commandEl.textContent = "/link " + data.code;
      if (expiresEl) expiresEl.textContent = "صالح لمدة 5 دقائق فقط. لا تشاركه مع أي شخص.";
      if (wrap) wrap.style.display = "block";
      this.setStatus("تم إنشاء الرمز. افتح البوت وأرسل الأمر الموضح أدناه.", false);
    } catch (error) {
      this.setStatus(error.message, true);
    } finally {
      const statusText = document.getElementById("telegram-link-status")?.textContent || "";
      if (button && !statusText.includes("مرتبط بالفعل")) button.disabled = false;
    }
  },


  async connect() {
    const button = document.getElementById("telegram-link-generate");
    if (button) button.disabled = true;
    this.setStatus("جارٍ تجهيز الربط الآمن وفتح Telegram...", false);
    try {
      const data = await this.request("/api/telegram/link-code", "POST");
      if (data.linked) {
        this.setStatus("هذا الحساب مرتبط بالفعل بحساب Telegram.", false);
        return;
      }
      const deepLink = "https://t.me/StockProDZ_Bot?start=" + encodeURIComponent(data.code);
      this.setStatus("تم إنشاء رمز آمن. جارٍ فتح بوت Stock Pro لإكمال الربط...", false);
      window.location.href = deepLink;
    } catch (error) {
      this.setStatus(error.message, true);
      if (button) button.disabled = false;
    }
  },

  async copyCode() {
    const code = document.getElementById("telegram-link-code")?.textContent || "";
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      UI.toast("تم نسخ رمز الربط", "success");
    } catch {
      UI.toast("تعذّر النسخ التلقائي. اضغط مطولاً على الرمز لنسخه.", "error");
    }
  }
};

// Keep the displayed connection state synchronized when the user returns from Telegram.
window.addEventListener("pageshow", () => {
  if (Auth.currentUser) TelegramLink.load();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && auth.currentUser) TelegramLink.load();
});
