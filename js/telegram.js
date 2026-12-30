/* إشعارات Telegram - أحداث الفروع والمخزون */
const TelegramAlert = {
  URL: "https://stock-pro-telegram.abdotlt33.workers.dev/api/telegram/notify",
  lastError: "",
  async send(data) {
    this.lastError = "";
    if (!data || !data.branchId || !auth.currentUser) return false;
    try {
      const idToken = await auth.currentUser.getIdToken();
      const response = await fetch(this.URL, {
        method: "POST",
        headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          branchId: String(data.branchId),
          action: String(data.action || "").slice(0, 80),
          details: String(data.details || "").slice(0, 240),
          debtId: /^[A-Za-z0-9_-]{1,150}$/.test(String(data.debtId || "")) ? String(data.debtId) : "",
          paymentAmount: Math.max(0, Number(data.paymentAmount) || 0),
          productIds: Array.isArray(data.productIds)
            ? [...new Set(data.productIds.map(id => String(id || "")).filter(id => /^[A-Za-z0-9_-]{1,150}$/.test(id)))].slice(0, 20)
            : []
        }),
        keepalive: true
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "telegram_notify_failed");
      if (result.sent !== true && !(result.stockAlerts > 0)) throw new Error((result.deliveryErrors || []).join("; ") || (result.recipients === 0 ? "telegram_no_recipient" : "telegram_not_delivered"));
      return true;
    } catch (e) {
      this.lastError = String(e?.message || "telegram_notify_failed");
      console.warn("Telegram alert failed", e);
      return false;
    }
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
  async check(sale) {
    if (!sale) return false;
    const branchId = sale.branchId || (Auth.role === "worker" ? Auth.branchId : Branches.activeId);
    const sent = await this.send({ branchId, action: "تسجيل عملية بيع", details: sale.invoiceNo + " · " + sale.total,
      productIds: (sale.items || []).map((i) => i.productId) });
    return sent;
  },
};
(() => {
  const branch = () => (Auth.role === "worker" ? Auth.branchId : Branches.activeId);
  const trackedActions = new Set([
    "إضافة منتج", "تعديل منتج", "حذف منتج", "تسجيل مشتريات",
    "حذف عملية شراء", "حذف فاتورة وإرجاع المخزون", "تسجيل مصروف", "حذف مصروف",
  ]);
  const log = Database.logActivity;
  Database.logActivity = function (action, details) {
    if (!trackedActions.has(action) && action !== "تسجيل عملية بيع") {
      TelegramAlert.send({ branchId: branch(), action, details: String(details || "") });
    }
    return log.apply(this, arguments);
  };

  const addProduct = Database.addProduct;
  Database.addProduct = async function (data, branchId) {
    const result = await addProduct.apply(this, arguments);
    await TelegramAlert.send({ branchId: branchId || branch(), action: "إضافة منتج",
      details: result.name + " · الكمية: " + Number(result.quantity || 0), productIds: [result.id] });
    return result;
  };

  const updateProduct = Database.updateProduct;
  Database.updateProduct = async function (id, data) {
    const result = await updateProduct.apply(this, arguments);
    await TelegramAlert.send({ branchId: branch(), action: "تعديل منتج",
      details: result.name + " · الكمية: " + Number(result.quantity || 0), productIds: [id] });
    return result;
  };

  const deleteProduct = Database.deleteProduct;
  Database.deleteProduct = async function (id) {
    const product = await this.getProduct(id);
    const result = await deleteProduct.apply(this, arguments);
    await TelegramAlert.send({ branchId: branch(), action: "حذف منتج",
      details: product?.name || id });
    return result;
  };

  const addPurchase = Database.addPurchase;
  Database.addPurchase = async function (productId, quantity, buyPrice, note) {
    const result = await addPurchase.apply(this, arguments);
    await TelegramAlert.send({ branchId: branch(), action: "تسجيل مشتريات",
      details: (result.productName || productId) + " · " + Number(quantity) + " قطعة",
      productIds: [productId] });
    return result;
  };

  const deletePurchase = Database.deletePurchase;
  Database.deletePurchase = async function (id) {
    let purchase = null;
    try { purchase = (await this.getPurchases()).find((item) => item.id === id) || null; } catch (e) {}
    const result = await deletePurchase.apply(this, arguments);
    await TelegramAlert.send({ branchId: branch(), action: "حذف عملية شراء",
      details: (purchase?.productName || purchase?.productId || id) + " · " + Number(purchase?.quantity || 0) + " قطعة",
      productIds: purchase?.productId ? [purchase.productId] : [] });
    return result;
  };

  const deleteSale = Database.deleteSale;
  Database.deleteSale = async function (id) {
    const result = await deleteSale.apply(this, arguments);
    await TelegramAlert.send({ branchId: result.branchId || branch(), action: "حذف فاتورة وإرجاع المخزون",
      details: result.invoiceNo + " · " + result.total, productIds: result.productIds || [] });
    return result;
  };

  const addExpense = Database.addExpense;
  Database.addExpense = async function (data, branchId) {
    const result = await addExpense.apply(this, arguments);
    await TelegramAlert.send({ branchId: branchId || branch(), action: "تسجيل مصروف",
      details: result.name + " · " + result.amount });
    return result;
  };

  const deleteExpense = Database.deleteExpense;
  Database.deleteExpense = async function (id) {
    let expense = null;
    try { expense = (await this.getExpenses()).find((item) => item.id === id) || null; } catch (e) {}
    const result = await deleteExpense.apply(this, arguments);
    await TelegramAlert.send({ branchId: branch(), action: "حذف مصروف",
      details: (expense?.name || id) + (expense?.amount ? " · " + expense.amount : "") });
    return result;
  };
})();
