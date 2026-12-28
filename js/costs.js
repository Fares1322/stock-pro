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
  // نقل البيانات القديمة: كل نقل وحذف يتمان في دفعة واحدة، فلا يضيع شيء
  async migrate() {
    if (Auth.role === "worker") return;
    const del = firebase.firestore.FieldValue.delete(), jobs = [], backup = [];
    for (const br of (await db.collection("users").doc(Auth.uid()).collection("branches").get()).docs) {
      for (const [col, priv] of [["products", "productCosts"], ["sales", "saleCosts"], ["purchases", "purchaseCosts"]]) {
        const done = await this.map(br.id, priv);
        for (const d of (await this.ref(br.id, col).get()).docs) {
          const x = d.data();
          if (!("buyPrice" in x || "cost" in x)) continue;
          backup.push({ path: d.ref.path, data: x });
          let keep, strip;
          if (col === "products") {
            keep = { buyPrice: Number(x.buyPrice) || 0, history: [{ at: 0, price: Number(x.buyPrice) || 0 }] };
            strip = { buyPrice: del };
          } else if (col === "sales") {
            keep = { cost: Number(x.cost) || 0, items: x.items || [] };
            strip = { cost: del, profit: del, items: (x.items || []).map(({ buyPrice, ...i }) => i) };
          } else {
            keep = { productId: x.productId, buyPrice: Number(x.buyPrice) || 0, pending: false, ...("previousBuyPrice" in x ? { previousBuyPrice: Number(x.previousBuyPrice) || 0 } : {}) };
            strip = { buyPrice: del, previousBuyPrice: del, total: del };
          }
          jobs.push({ target: this.ref(br.id, priv).doc(d.id), keep: done[d.id] ? null : keep, source: d.ref, strip });
        }
      }
    }
    if (!jobs.length) return UI.toast("لا توجد بيانات قديمة للنقل", "success");
    const a = Object.assign(document.createElement("a"), { download: "StockPro-backup.json",
      href: URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: "application/json" })) });
    a.click();
    for (let i = 0; i < jobs.length; i += 200) {
      const batch = db.batch();
      jobs.slice(i, i + 200).forEach((j) => { if (j.keep) batch.set(j.target, j.keep); batch.update(j.source, j.strip); });
      await batch.commit();
    }
    Database.invalidateCache("products|"); Database.invalidateCache("sales|"); Database.invalidateCache("stats|");
    UI.toast("تم نقل أسعار الشراء (" + jobs.length + ")", "success");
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
