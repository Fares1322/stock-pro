/* فصل سعر الشراء عن البيانات التي يقرؤها العمال */
const Costs = {
  can(...p) { return Auth.role !== "worker" || p.some((k) => Auth.permissions[k] === true); },
  get canRead() { return this.can("viewPurchasePrice", "viewInventoryCost", "viewFinancialReports"); },
  branch() { return (Auth.role === "worker" ? Auth.branchId : null) || Branches.activeId; },
  ref(b, name) { return db.collection("users").doc(Auth.uid()).collection("branches").doc(b).collection(name); },
  async map(b, name) {
    const s = await this.ref(b, name).get();
    return Object.fromEntries(s.docs.map((d) => [d.id, d.data()]));
  },
  set(b, id, price) {
    return this.ref(b, "productCosts").doc(id).set({ buyPrice: price,
      history: firebase.firestore.FieldValue.arrayUnion({ at: Date.now(), price }) }, { merge: true });
  },
  priceAt(c, at) {
    if (!c) return undefined;
    const h = [...(c.history || [])].sort((a, z) => a.at - z.at);
    const hit = h.filter((x) => x.at <= at).pop() || h[0];
    return hit ? hit.price : c.buyPrice;
  },
  // المدير فقط: احتساب متوسط الشراء لمشتريات العمال
  async settle(b) {
    if (Auth.role === "worker") return;
    const s = await this.ref(b, "purchaseCosts").where("pending", "==", true).get();
    for (const d of s.docs.sort((a, z) => a.data().at - z.data().at)) {
      await db.runTransaction(async (tx) => {
        const x = (await tx.get(d.ref)).data();
        if (!x?.pending) return;
        const cref = this.ref(b, "productCosts").doc(x.productId);
        const c = (await tx.get(cref)).data();
        const p = (await tx.get(this.ref(b, "products").doc(x.productId))).data();
        const old = Number(c?.buyPrice ?? p?.buyPrice) || 0;
        const qty = x.qtyBefore + x.quantity;
        const price = Math.round(((x.qtyBefore * old + x.quantity * x.buyPrice) / qty) * 100) / 100;
        tx.set(cref, { buyPrice: price, history: [...(c?.history || [{ at: 0, price: old || price }]), { at: x.at, price }] });
        tx.update(d.ref, { pending: false, previousBuyPrice: old });
      });
    }
  },
  async products(list, b) {
    if (!this.canRead) return list.map(({ buyPrice, ...p }) => p);
    await this.settle(b);
    const m = await this.map(b, "productCosts");
    return list.map((p) => (m[p.id] ? { ...p, buyPrice: m[p.id].buyPrice } : p));
  },
  async sales(list, b) {
    if (!this.canRead) return list.map(({ cost, profit, ...s }) => s);
    await this.settle(b);
    const [m, old] = [await this.map(b, "productCosts"), await this.map(b, "saleCosts")];
    return list.map((s) => {
      let cost = s.cost ?? old[s.id]?.cost;
      if (cost === undefined) {
        const prices = (s.items || []).map((i) => this.priceAt(m[i.productId], Date.parse(s.date)));
        if (prices.some((v) => v === undefined)) return s;
        cost = prices.reduce((t, v, k) => t + v * s.items[k].quantity, 0);
      }
      return { ...s, cost, profit: (Number(s.total) || 0) - cost };
    });
  },
  async purchases(list, b) {
    if (!this.canRead) return list.map(({ buyPrice, total, ...p }) => p);
    const m = await this.map(b, "purchaseCosts");
    return list.map((p) => (m[p.id] ? { ...p, buyPrice: m[p.id].buyPrice, total: m[p.id].buyPrice * p.quantity } : p));
  },
  async byBranch(list, fn) {
    const out = [];
    for (const b of new Set(list.map((x) => x.branchId))) out.push(...await this[fn](list.filter((x) => x.branchId === b), b));
    return out;
  },
  // ترحيل مالي آمن وقابل لإعادة المحاولة: لا تُحذف الحقول إلا مع حفظ النسخة الخاصة في الدفعة نفسها.
  async migrate() {
    if (Auth.role !== "manager") throw new Error("الترحيل متاح للمدير فقط");
    const del = firebase.firestore.FieldValue.delete(), jobs = [], backup = [];
    const branches = await db.collection("users").doc(Auth.uid()).collection("branches").get();
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
    for (const br of branches.docs) {
      for (const [col, priv] of [["products", "productCosts"], ["sales", "saleCosts"], ["purchases", "purchaseCosts"]]) {
        const existingPrivate = await this.map(br.id, priv);
        const sources = await this.ref(br.id, col).get();
        for (const d of sources.docs) {
          const x = d.data() || {};
          let keep = null, strip = null, sensitive = false;
          if (col === "products" && has(x, "buyPrice")) {
            const price = Number(x.buyPrice);
            keep = { buyPrice: Number.isFinite(price) ? price : 0,
              history: firebase.firestore.FieldValue.arrayUnion({ at: 0, price: Number.isFinite(price) ? price : 0 }) };
            strip = { buyPrice: del }; sensitive = true;
          } else if (col === "sales") {
            const items = Array.isArray(x.items) ? x.items : [];
            const itemHasCost = items.some(i => has(i, "buyPrice") || has(i, "cost") || has(i, "profit"));
            let cost = has(x, "cost") ? Number(x.cost) : (has(x, "profit") ? Number(x.total || 0) - Number(x.profit || 0) : undefined);
            if (cost === undefined && itemHasCost) {
              cost = items.reduce((sum, i) => sum + (Number(i.buyPrice ?? i.cost) || 0) * (Number(i.quantity) || 0), 0);
            }
            if (cost !== undefined || has(x, "profit") || itemHasCost) {
              const safeCost = Number.isFinite(cost) ? cost : 0;
              keep = { cost: safeCost };
              strip = { cost: del, profit: del };
              if (itemHasCost) strip.items = items.map(({ buyPrice, cost: itemCost, profit, ...i }) => i);
              sensitive = true;
            }
          } else if (col === "purchases") {
            const quantity = Number(x.quantity) || 0;
            const price = has(x, "buyPrice") ? Number(x.buyPrice) :
              (has(x, "total") && quantity > 0 ? Number(x.total) / quantity : undefined);
            if (price !== undefined || has(x, "previousBuyPrice") || has(x, "total")) {
              const safePrice = Number.isFinite(price) ? price : 0;
              keep = { productId: x.productId || null, quantity, buyPrice: safePrice, pending: false };
              if (has(x, "previousBuyPrice")) keep.previousBuyPrice = Number(x.previousBuyPrice) || 0;
              strip = { buyPrice: del, previousBuyPrice: del, total: del };
              sensitive = true;
            }
          }
          if (!sensitive) continue;
          backup.push({ path: d.ref.path, data: x });
          // لا تستبدل تكلفة سبق ترحيلها أو تحديثها في المجموعة الخاصة.
          if (existingPrivate[d.id]) keep = null;
          jobs.push({ target: this.ref(br.id, priv).doc(d.id), keep, source: d.ref, strip });
        }
      }
    }
    if (!jobs.length) {
      UI.toast("لم نعثر على حقول مالية قديمة في مستندات الفروع. لم يتم حذف أو تعديل أي بيانات.", "success");
      return { migrated: 0 };
    }
    // حاول تنزيل نسخة احتياطية قبل بدء أي تغيير.
    const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { download: "StockPro-backup.json", href: url });
    document.body.appendChild(a); a.click(); a.remove();
    for (let i = 0; i < jobs.length; i += 200) {
      const batch = db.batch();
      jobs.slice(i, i + 200).forEach(j => {
        if (j.keep) batch.set(j.target, j.keep, { merge: true });
        batch.update(j.source, j.strip);
      });
      await batch.commit();
    }
    URL.revokeObjectURL(url);
    Database.invalidateCache("products|"); Database.invalidateCache("sales|"); Database.invalidateCache("stats|");
    UI.toast("اكتمل نقل " + jobs.length + " سجلاً مالياً وإزالة الحقول الحساسة من السجلات الأصلية.", "success");
    return { migrated: jobs.length };
  },
};

(() => {
  const D = Database;
  const wrap = (name, after) => { const f = D[name]; D[name] = async function (...a) { return after(await f.apply(this, a), a); }; };
  wrap("getProducts", (l) => Costs.products(l, Costs.branch()));
  wrap("getProduct", async (p) => p && (await Costs.products([p], Costs.branch()))[0]);
  wrap("findByBarcode", async (p, a) => p && (await Costs.products([p], a[1] || Costs.branch()))[0]);
  wrap("getSales", (l) => Costs.sales(l, Costs.branch()));
  wrap("getPurchases", (l) => Costs.purchases(l, Costs.branch()));
  wrap("getManagerSalesReports", (l) => Costs.byBranch(l, "sales"));
  wrap("getManagerProductsReports", (l) => Costs.byBranch(l, "products"));
  const save = async (r, data, b) => {
    if (Number(data.buyPrice) > 0) { await Costs.set(b, r.id, Number(data.buyPrice)); D.invalidateCache("stats|"); D.invalidateCache("products|"); }
    return r;
  };
  wrap("addProduct", (r, a) => save(r, a[0], a[1] || Costs.branch()));
  wrap("updateProduct", (r, a) => save(r, a[1], Costs.branch()));

  D.addPurchase = async function (productId, quantity, buyPrice, note) {
    quantity = Number(quantity); buyPrice = Number(buyPrice);
    if (!productId || !(quantity > 0) || !Number.isFinite(buyPrice) || buyPrice < 0) throw new Error(t("required"));
    if (!Costs.can("inputPurchaseCost")) throw new Error("ليس لديك صلاحية إدخال تكلفة الشراء");
    const b = Costs.branch(), pref = this.col("products").doc(productId), ref = this.col("purchases").doc();
    const name = await db.runTransaction(async (tx) => {
      const p = (await tx.get(pref)).data();
      if (!p) throw new Error("Product not found");
      const before = Number(p.quantity) || 0, stamp = firebase.firestore.FieldValue.serverTimestamp();
      tx.update(pref, { quantity: before + quantity, lastPurchaseId: ref.id, updatedAt: stamp });
      tx.set(ref, { productId, productName: p.name, quantity, previousPurchaseId: p.lastPurchaseId || null,
        note: note || "", createdAt: stamp, date: new Date().toISOString() });
      tx.set(Costs.ref(b, "purchaseCosts").doc(ref.id), { productId, quantity, buyPrice, qtyBefore: before, at: Date.now(), pending: true });
      return p.name;
    });
    await Costs.settle(b);
    this.invalidateCache("products|"); this.invalidateCache("stats|");
    try { await this.logActivity("تسجيل مشتريات", name + " · " + quantity + " قطعة"); } catch (e) { console.warn(e); }
    return { id: ref.id, total: quantity * buyPrice, productName: name };
  };

  const oldDelete = D.deletePurchase;
  D.deletePurchase = async function (id) {
    if (Auth.role === "worker") throw new Error("حذف المشتريات للمدير فقط");
    const b = Costs.branch();
    await Costs.settle(b);
    const cref = Costs.ref(b, "purchaseCosts").doc(id);
    const c = (await cref.get()).data();
    if (!c) return oldDelete.call(this, id);
    await db.runTransaction(async (tx) => {
      const ref = this.col("purchases").doc(id), op = (await tx.get(ref)).data();
      if (!op) throw new Error(t("operationNotFound"));
      const pref = this.col("products").doc(op.productId), p = (await tx.get(pref)).data();
      if (!p) throw new Error(t("restoreProductBeforeDelete"));
      if (p.lastPurchaseId && p.lastPurchaseId !== id) throw new Error(t("deleteNewerPurchaseFirst"));
      if (p.quantity < op.quantity) throw new Error(t("purchaseStockAlreadyUsed"));
      tx.update(pref, { quantity: p.quantity - op.quantity, lastPurchaseId: op.previousPurchaseId || firebase.firestore.FieldValue.delete() });
      if (c.previousBuyPrice !== undefined) tx.set(Costs.ref(b, "productCosts").doc(op.productId), { buyPrice: c.previousBuyPrice,
        history: firebase.firestore.FieldValue.arrayUnion({ at: Date.now(), price: c.previousBuyPrice }) }, { merge: true });
      tx.delete(ref); tx.delete(cref);
    });
    this.invalidateCache("products|"); this.invalidateCache("stats|");
    return { legacy: false };
  };
})();
