/* إشعارات Telegram */
const TelegramAlert = {
  URL: "https://script.google.com/macros/s/AKfycbwPAUo0pLS2mDaWUFn6gMSc89c880Ttx_-AEkKYF0vKTWrg4gSVRE6jyL8aY18a-6knaA/exec",
  async send(data) {
    if (!this.URL || !data.branchId) return;
    try {
      const idToken = await auth.currentUser.getIdToken();
      const who = Auth.profile?.employeeName || Auth.profile?.name || "";
      await fetch(this.URL, { method: "POST", mode: "no-cors", keepalive: true, body: JSON.stringify({ idToken, who, ...data }) });
    } catch (e) { console.warn("Telegram alert failed", e); }
  },
  invoice(sale) {
    const bar = "━━━━━━━━━━━━";
    const items = sale.items.slice(0, 30).map((i, n) => (n + 1) + ". " + i.name +
      "\nالكمية: " + i.quantity + " | السعر: " + UI.money(i.sellPrice) +
      "\nالمبلغ: " + UI.money(i.lineTotal ?? i.quantity * i.sellPrice));
    if (sale.items.length > 30) items.push("… وأصناف أخرى: " + (sale.items.length - 30));
    const pieces = sale.items.reduce((t, i) => t + Number(i.quantity), 0);
    return [bar, "🧾 فاتورة بيع رقم: " + sale.invoiceNo,
      "📅 التاريخ: " + new Date(sale.date).toLocaleString("fr-DZ", { dateStyle: "short", timeStyle: "short" }),
      bar, items.join("\n\n"), bar, "📦 عدد القطع: " + pieces,
      "💰 الإجمالي: " + UI.money(sale.total), bar].join("\n");
  },
  check(sale) {
    if (!sale) return;
    this.send({ branchId: sale.branchId, action: "تسجيل عملية بيع", details: sale.invoiceNo + " · " + sale.total,
      lines: this.invoice(sale), productIds: sale.items.map((i) => i.productId) });
  },
};
(() => {
  const branch = () => (Auth.role === "worker" ? Auth.branchId : Branches.activeId);
  const log = Database.logActivity;
  Database.logActivity = function (action, details) {
    if (action !== "تسجيل عملية بيع") TelegramAlert.send({ branchId: branch(), action, details: String(details || "") });
    return log.apply(this, arguments);
  };
  const addExpense = Database.addExpense;
  Database.addExpense = async function (data, b) {
    const r = await addExpense.apply(this, arguments);
    TelegramAlert.send({ branchId: b || branch(), action: "تسجيل مصروف", details: r.name + " · " + r.amount });
    return r;
  };
  const deletePurchase = Database.deletePurchase;
  Database.deletePurchase = async function (id) {
    const r = await deletePurchase.apply(this, arguments);
    TelegramAlert.send({ branchId: branch(), action: "حذف عملية شراء", details: id });
    return r;
  };
})();
