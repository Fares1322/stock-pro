/**
 * StockPro - Database (Firestore) - Multi-tenant by UID
 */
const Database = {
  // Phase 8: lightweight in-memory cache to cut redundant Firebase reads
  _cache: Object.create(null),
  _inflight: Object.create(null),
  _ttlMs: 25000,

  _cacheKey(parts) {
    return parts.map((p) => String(p == null ? "" : p)).join("|");
  },

  _getCached(key) {
    const hit = this._cache[key];
    if (!hit) return null;
    if (Date.now() - hit.at > this._ttlMs) {
      delete this._cache[key];
      return null;
    }
    return hit.value;
  },

  _setCached(key, value) {
    this._cache[key] = { at: Date.now(), value };
    return value;
  },

  invalidateCache(scope) {
    if (!scope) {
      this._cache = Object.create(null);
      this._inflight = Object.create(null);
      return;
    }
    const prefix = String(scope);
    Object.keys(this._cache).forEach((k) => {
      if (k.startsWith(prefix)) delete this._cache[k];
    });
    Object.keys(this._inflight).forEach((k) => {
      if (k.startsWith(prefix)) delete this._inflight[k];
    });
  },

  async _cachedRead(key, loader) {
    const cached = this._getCached(key);
    if (cached !== null) return cached;
    if (this._inflight[key]) return this._inflight[key];
    const promise = (async () => {
      try {
        const value = await loader();
        return this._setCached(key, value);
      } finally {
        delete this._inflight[key];
      }
    })();
    this._inflight[key] = promise;
    return promise;
  },

  col(name, explicitBranchId = null) {
    const uid = Auth.uid();
    if (!uid) throw new Error("Not authenticated");
    const userRef = db.collection("users").doc(uid);
    if (name === "branches") return userRef.collection("branches");
    const branchId = (Auth.role === "worker" ? Auth.branchId : null) || explicitBranchId || (typeof Branches !== "undefined" ? Branches.activeId : null);
    if (!branchId) throw new Error(t("selectBranchRequired"));
    return userRef.collection("branches").doc(branchId).collection(name);
  },

  // ---- Branches (Phase 1: owner-managed branch directory only) ----
  async getBranches() {
    if (Auth.role === "worker") {
      const doc = await db.collection("users").doc(Auth.uid()).collection("branches").doc(Auth.branchId).get();
      return doc.exists ? [{ id: doc.id, ...doc.data() }] : [];
    }
    const snap = await this.col("branches").orderBy("createdAt", "asc").get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },

  async addBranch(data) {
    const name = String(data.name || "").trim();
    const code = String(data.code || "").trim().toUpperCase();
    const type = String(data.type || "general").trim();
    const location = String(data.location || "").trim();
    if (!name) throw new Error(t("required"));
    if (code) {
      const duplicate = await this.col("branches").where("code", "==", code).limit(1).get();
      if (!duplicate.empty) throw new Error(t("branchCodeExists"));
    }
    const now = firebase.firestore.FieldValue.serverTimestamp();
    const ref = await this.col("branches").add({
      name, code, type, location, active: true,
      createdAt: now, updatedAt: now,
    });
    return { id: ref.id, name, code, type, location, active: true };
  },

  async updateBranch(id, data) {
    if (!id) throw new Error(t("required"));
    const name = String(data.name || "").trim();
    const code = String(data.code || "").trim().toUpperCase();
    if (!name) throw new Error(t("required"));
    if (code) {
      const duplicate = await this.col("branches").where("code", "==", code).limit(2).get();
      if (duplicate.docs.some((d) => d.id !== id)) throw new Error(t("branchCodeExists"));
    }
    await this.col("branches").doc(id).update({
      name, code, type: String(data.type || "general"),
      location: String(data.location || "").trim(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  },

  async setBranchActive(id, active) {
    if (!id) throw new Error(t("required"));
    await this.col("branches").doc(id).update({
      active: !!active,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  },

  // ---- Safe legacy data import (copy only; never delete the source) ----
  async getLegacySummary() {
    const uid = Auth.uid();
    if (!uid) throw new Error("Not authenticated");
    const userRef = db.collection("users").doc(uid);
    const names = ["products", "sales", "purchases", "expenses"];
    const result = {};
    for (const name of names) {
      const snap = await userRef.collection(name).get();
      result[name] = snap.size;
    }
    return result;
  },

  async importLegacyDataToBranch(branchId) {
    const uid = Auth.uid();
    if (!uid || !branchId) throw new Error(t("selectBranchRequired"));
    const userRef = db.collection("users").doc(uid);
    const branchRef = userRef.collection("branches").doc(branchId);
    const branchSnap = await branchRef.get();
    if (!branchSnap.exists) throw new Error(t("branchNotFound"));
    if (branchSnap.data().legacyImportCompleted === true) throw new Error(t("legacyAlreadyImported"));

    const names = ["products", "sales", "purchases", "expenses"];
    const summary = {};
    let copied = 0;
    for (const name of names) {
      const oldSnap = await userRef.collection(name).get();
      summary[name] = oldSnap.size;
      if (oldSnap.empty) continue;
      const target = branchRef.collection(name);
      // Keep original document IDs and never overwrite any existing branch record.
      const existingSnap = await target.get();
      const existing = new Set(existingSnap.docs.map((d) => d.id));
      let batch = db.batch();
      let writes = 0;
      for (const oldDoc of oldSnap.docs) {
        if (existing.has(oldDoc.id)) continue;
        batch.set(target.doc(oldDoc.id), oldDoc.data());
        writes++; copied++;
        if (writes === 400) { await batch.commit(); batch = db.batch(); writes = 0; }
      }
      if (writes) await batch.commit();
    }
    await branchRef.update({
      legacyImportCompleted: true,
      legacyImportSummary: summary,
      legacyImportedAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    return { copied, summary };
  },

  // Manager-visible audit trail. Workers can create only their own records in their assigned branch.
  async logActivity(action, details = {}) {
    const branchId = Auth.role === "worker" ? Auth.branchId : Branches.activeId;
    if (!branchId) return false;
    const ref = this.col("activityLogs", branchId).doc();
    await ref.set({
      action: String(action || "activity"),
      details: String(details || "").slice(0, 240),
      workerUid: Auth.role === "worker" ? Auth.currentUser?.uid : null,
      workerName: Auth.profile?.employeeName || Auth.profile?.name || Auth.currentUser?.email || "المدير",
      actorRole: Auth.role || "manager",
      branchId,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      date: new Date().toISOString()
    });
    return true;
  },

  async getManagerActivityReports() {
    if (Auth.role !== "manager" || !Auth.ownerUid) throw new Error("سجل النشاط متاح للمدير فقط");
    const branches = await db.collection("users").doc(Auth.ownerUid).collection("branches").get();
    const rows = [];
    for (const branch of branches.docs) {
      const snap = await branch.ref.collection("activityLogs").orderBy("date", "desc").limit(250).get();
      snap.forEach(doc => rows.push({ id: doc.id, ...doc.data(), branchName: branch.data().name || branch.id }));
    }
    return rows.sort((a,b) => new Date(b.date || 0) - new Date(a.date || 0));
  },

  // ---- Products ----
  async getProducts() {
    const branchId = (Auth.role === "worker" ? Auth.branchId : null) || (typeof Branches !== "undefined" ? Branches.activeId : null) || "none";
    const key = this._cacheKey(["products", Auth.uid(), branchId]);
    return this._cachedRead(key, async () => {
      const snap = await this.col("products").orderBy("name").get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
  },

  async getProduct(id) {
    const doc = await this.col("products").doc(id).get();
    return doc.exists ? { id: doc.id, ...doc.data() } : null;
  },

  async findByBarcode(barcode, branchId = null) {
    if (!barcode) return null;
    const snap = await this.col("products", branchId).where("barcode", "==", String(barcode).trim()).limit(1).get();
    if (snap.empty) return null;
    const d = snap.docs[0];
    return { id: d.id, ...d.data() };
  },

  async addProduct(data, branchId = null) {
    const payload = {
      name: String(data.name || "").trim(),
      sku: String(data.sku || "").trim(),
      barcode: String(data.barcode || "").trim(),
      category: String(data.category || "").trim(),
      quantity: Number(data.quantity) || 0,
      sellPrice: Number(data.sellPrice) || 0,
      description: String(data.description || "").trim(),
      image: data.image || "",
      minStock: Number(data.minStock) >= 0 ? Number(data.minStock) : 5,
      expiryDate: /^\d{4}-\d{2}-\d{2}$/.test(String(data.expiryDate || "")) ? String(data.expiryDate) : "",
      expiryAt: /^\d{4}-\d{2}-\d{2}$/.test(String(data.expiryDate || "")) ? firebase.firestore.Timestamp.fromDate(new Date(String(data.expiryDate) + "T23:00:00.000Z")) : null,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    };
    if (!payload.name) throw new Error(t("required"));
    const ref = await this.col("products", branchId).add(payload);
    this.invalidateCache("products|");
    this.invalidateCache("stats|");
    try { await this.logActivity("إضافة منتج", payload.name); } catch (e) { console.warn("Activity log failed", e); }
    return { id: ref.id, ...payload };
  },

  async updateProduct(id, data) {
    const payload = {
      name: String(data.name || "").trim(),
      sku: String(data.sku || "").trim(),
      barcode: String(data.barcode || "").trim(),
      category: String(data.category || "").trim(),
      quantity: Number(data.quantity) || 0,
      sellPrice: Number(data.sellPrice) || 0,
      description: String(data.description || "").trim(),
      image: data.image || "",
      minStock: Number(data.minStock) >= 0 ? Number(data.minStock) : 5,
      expiryDate: /^\d{4}-\d{2}-\d{2}$/.test(String(data.expiryDate || "")) ? String(data.expiryDate) : "",
      expiryAt: /^\d{4}-\d{2}-\d{2}$/.test(String(data.expiryDate || "")) ? firebase.firestore.Timestamp.fromDate(new Date(String(data.expiryDate) + "T23:00:00.000Z")) : null,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    };
    if (!payload.name) throw new Error(t("required"));
    await this.col("products").doc(id).update(payload);
    this.invalidateCache("products|");
    this.invalidateCache("stats|");
    try { await this.logActivity("تعديل منتج", payload.name); } catch (e) { console.warn("Activity log failed", e); }
    return { id, ...payload };
  },

  async deleteProduct(id) {
    const product = await this.getProduct(id);
    await this.col("products").doc(id).delete();
    this.invalidateCache("products|");
    this.invalidateCache("stats|");
    try { await this.logActivity("حذف منتج", product?.name || id); } catch (e) { console.warn("Activity log failed", e); }
  },

  async adjustStock(productId, delta, transaction) {
    const ref = this.col("products").doc(productId);
    if (transaction) {
      const doc = await transaction.get(ref);
      if (!doc.exists) throw new Error("Product not found");
      const q = (doc.data().quantity || 0) + delta;
      if (q < 0) throw new Error(t("insufficientStock"));
      transaction.update(ref, {
        quantity: q,
        stockAdjustmentAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      return q;
    }
    return db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (!doc.exists) throw new Error("Product not found");
      const q = (doc.data().quantity || 0) + delta;
      if (q < 0) throw new Error(t("insufficientStock"));
      tx.update(ref, {
        quantity: q,
        stockAdjustmentAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      return q;
    });
  },

  // ---- Sales ----
  async addSale(items, note, saleId) {
    // items: [{ productId, name, quantity, sellPrice }]
    if (!Array.isArray(items) || !items.length) throw new Error(t("emptyCart"));

    const uid = Auth.uid();
    if (!uid) throw new Error("Not authenticated");

    // Consolidate repeated product rows and validate all user-supplied values.
    const grouped = new Map();
    for (const item of items) {
      const productId = String(item.productId || "");
      const quantity = Number(item.quantity);
      const sellPrice = Number(item.sellPrice);
      if (!productId || !Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isFinite(sellPrice) || sellPrice < 0) {
        throw new Error(t("required"));
      }
      const current = grouped.get(productId);
      if (current) {
        current.quantity += quantity;
        // Keep the selected sale price for the product row.
        current.sellPrice = sellPrice;
      } else {
        grouped.set(productId, {
          productId,
          quantity,
          sellPrice,
          name: String(item.name || ""),
        });
      }
    }

    const result = await db.runTransaction(async (tx) => {
      const productsCol = this.col("products");
      const saleRef = saleId ? this.col("sales").doc(saleId) : this.col("sales").doc();
      // منع التكرار: إن كانت العملية محفوظة سابقاً نعيدها دون خصم جديد
      if (saleId) {
        const existing = await tx.get(saleRef);
        if (existing.exists) return { id: saleRef.id, ...existing.data() };
      }
      const rows = Array.from(grouped.values());
      const refs = rows.map((item) => productsCol.doc(item.productId));

      // Firestore requires every transaction read to finish before the first write.
      const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
      const updates = [];
      const saleItems = [];

      for (let index = 0; index < rows.length; index++) {
        const item = rows[index];
        const snap = snapshots[index];
        if (!snap.exists) throw new Error("Product not found: " + item.name);

        const product = snap.data();
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Algiers", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        if (product.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(product.expiryDate) && product.expiryDate < today) throw new Error("⛔ لا يمكن بيع المنتج «" + (product.name || item.name) + "» لأنه منتهي الصلاحية (" + product.expiryDate + ").");
        const available = Number(product.quantity) || 0;
        if (item.quantity > available) {
          throw new Error(t("insufficientStock") + ": " + (product.name || item.name) + " (" + available + ")");
        }

        updates.push({ ref: refs[index], quantity: available - item.quantity });
        saleItems.push({
          productId: item.productId,
          name: String(product.name || item.name),
          quantity: item.quantity,
          sellPrice: item.sellPrice,
          lineTotal: item.quantity * item.sellPrice,
        });
      }

      const total = saleItems.reduce((sum, item) => sum + item.lineTotal, 0);
      const saleDate = new Date();
      const invoiceNo = `SP-${saleDate.getFullYear()}${String(saleDate.getMonth()+1).padStart(2,"0")}${String(saleDate.getDate()).padStart(2,"0")}-${saleRef.id.slice(0,8).toUpperCase()}`;

      // Writes begin only after all product documents have been read and validated.
      for (const update of updates) {
        tx.update(update.ref, {
          quantity: update.quantity,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
      }
      tx.set(saleRef, {
        items: saleItems,
        invoiceNo,
        total,
        note: note || "",
        workerUid: Auth.role === "worker" ? Auth.uid() : null,
        workerName: Auth.role === "worker" ? (Auth.profile?.employeeName || Auth.profile?.name || Auth.currentUser?.displayName || Auth.currentUser?.email || "عامل") : (Auth.profile?.storeName || Auth.profile?.name || Auth.currentUser?.displayName || Auth.currentUser?.email || "المدير"),
        branchId: (Auth.role === "worker" ? Auth.branchId : Branches.activeId) || null,
        createdByRole: Auth.role || "manager",
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        date: saleDate.toISOString(),
      });

      return { id: saleRef.id, invoiceNo, items: saleItems, total, date: saleDate.toISOString(), workerUid: Auth.role === "worker" ? Auth.currentUser?.uid : null, workerName: Auth.role === "worker" ? (Auth.profile?.employeeName || Auth.profile?.name || Auth.currentUser?.displayName || Auth.currentUser?.email || "عامل") : (Auth.profile?.storeName || Auth.profile?.name || Auth.currentUser?.displayName || Auth.currentUser?.email || "المدير"), branchId: (Auth.role === "worker" ? Auth.branchId : Branches.activeId) || null };
    });
    this.invalidateCache("sales|");
    this.invalidateCache("products|");
    this.invalidateCache("stats|");
    const log = this.logActivity("تسجيل عملية بيع", result.invoiceNo + " · " + result.total).catch((e) => console.warn("Activity log failed", e));
    await log;
    return result;
  },

  async deleteSale(id) {
    const uid = Auth.uid();
    if (!uid) throw new Error("Not authenticated");
    const saleRef = this.col("sales").doc(id);
    const productsCol = this.col("products");

    const result = await db.runTransaction(async (tx) => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists) throw new Error(t("operationNotFound"));
      const sale = saleSnap.data();
      const items = Array.isArray(sale.items) ? sale.items : [];
      const refs = items.map((item) => productsCol.doc(item.productId));
      const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
      const updates = [];
      for (let i = 0; i < items.length; i++) {
        if (!snapshots[i].exists) throw new Error(t("restoreProductBeforeDelete"));
        const current = Number(snapshots[i].data().quantity) || 0;
        updates.push({ ref: refs[i], quantity: current + (Number(items[i].quantity) || 0) });
      }
      updates.forEach((item) => tx.update(item.ref, {
        quantity: item.quantity,
        stockAdjustmentAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }));
      tx.delete(saleRef);
      return { restoredItems: items.length, invoiceNo: sale.invoiceNo || id, total: sale.total || 0,
        productIds: [...new Set(items.map((item) => String(item.productId || "")).filter(Boolean))],
        branchId: (Auth.role === "worker" ? Auth.branchId : Branches.activeId) || null };
    });
    this.invalidateCache("sales|");
    this.invalidateCache("products|");
    this.invalidateCache("stats|");
    try { await this.logActivity("حذف فاتورة وإرجاع المخزون", result.invoiceNo + " · " + result.total); } catch (e) { console.warn("Activity log failed", e); }
    return result;
  },

  // Manager-only: read sales across the shop's branch subcollections for reporting.
  async getManagerSalesReports() {
    if (Auth.role !== "manager" || !Auth.ownerUid) throw new Error("هذه التقارير متاحة للمدير فقط");
    const ownerRef = db.collection("users").doc(Auth.ownerUid);
    const branchesSnap = await ownerRef.collection("branches").get();
    const all = [];
    for (const branchDoc of branchesSnap.docs) {
      const salesSnap = await branchDoc.ref.collection("sales").orderBy("date", "desc").get();
      salesSnap.forEach(doc => all.push({ id: doc.id, ...doc.data(), branchId: branchDoc.id, branchName: branchDoc.data().name || branchDoc.id }));
    }
    return all.sort((a,b) => new Date(b.date || 0) - new Date(a.date || 0));
  },

  // Manager-only: current inventory snapshot across all branches for comparison reports.
  async getManagerProductsReports() {
    if (Auth.role !== "manager" || !Auth.ownerUid) throw new Error("هذه التقارير متاحة للمدير فقط");
    const ownerRef = db.collection("users").doc(Auth.ownerUid);
    const branchesSnap = await ownerRef.collection("branches").get();
    const all = [];
    for (const branchDoc of branchesSnap.docs) {
      const productsSnap = await branchDoc.ref.collection("products").get();
      productsSnap.forEach(doc => all.push({ id: doc.id, ...doc.data(), branchId: branchDoc.id, branchName: branchDoc.data().name || branchDoc.id }));
    }
    return all;
  },

  // Manager-only: read expenses across all branches for consolidated financial reports.
  async getManagerExpensesReports() {
    if (Auth.role !== "manager" || !Auth.ownerUid) throw new Error("هذه التقارير متاحة للمدير فقط");
    const ownerRef = db.collection("users").doc(Auth.ownerUid);
    const branchesSnap = await ownerRef.collection("branches").get();
    const all = [];
    for (const branchDoc of branchesSnap.docs) {
      const expensesSnap = await branchDoc.ref.collection("expenses").orderBy("date", "desc").get();
      expensesSnap.forEach(doc => all.push({ id: doc.id, ...doc.data(), branchId: branchDoc.id, branchName: branchDoc.data().name || branchDoc.id }));
    }
    return all.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  },

  async getSales(fromDate, toDate) {
    const branchId = (Auth.role === "worker" ? Auth.branchId : null) || (typeof Branches !== "undefined" ? Branches.activeId : null) || "none";
    const key = this._cacheKey(["sales", Auth.uid(), branchId]);
    let list = await this._cachedRead(key, async () => {
      const snap = await this.col("sales").orderBy("date", "desc").get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
    // Filters are applied client-side so cached full list stays reusable.
    if (fromDate) {
      const f = new Date(fromDate).getTime();
      list = list.filter((s) => new Date(s.date).getTime() >= f);
    }
    if (toDate) {
      const tEnd = new Date(toDate);
      tEnd.setHours(23, 59, 59, 999);
      list = list.filter((s) => new Date(s.date).getTime() <= tEnd.getTime());
    }
    return list;
  },

  // ---- Purchases ----
  async addPurchase(productId, quantity, buyPrice, note) {
    quantity = Number(quantity);
    buyPrice = Number(buyPrice);
    if (!productId || quantity <= 0) throw new Error(t("required"));
    if (Auth.role === "worker" && Auth.permissions.inputPurchaseCost !== true) {
      throw new Error("ليس لديك صلاحية إدخال تكلفة الشراء");
    }
    if (!Number.isFinite(buyPrice) || buyPrice < 0) throw new Error(t("required"));

    const result = await db.runTransaction(async (tx) => {
      const uid = Auth.uid();
      const pref = this.col("products").doc(productId);
      const pdoc = await tx.get(pref);
      if (!pdoc.exists) throw new Error("Product not found");
      const pdata = pdoc.data();
      const newQty = (pdata.quantity || 0) + quantity;
      // Optional: update avg buy price weighted
      const oldQty = pdata.quantity || 0;
      const oldBuy = pdata.buyPrice || 0;
      const avgBuy = newQty > 0 ? (oldQty * oldBuy + quantity * buyPrice) / newQty : buyPrice;

      const purchRef = this.col("purchases").doc();
      tx.update(pref, {
        quantity: newQty,
        buyPrice: Math.round(avgBuy * 100) / 100,
        lastPurchaseId: purchRef.id,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      tx.set(purchRef, {
        productId,
        productName: pdata.name,
        quantity,
        buyPrice,
        previousBuyPrice: Number(pdata.buyPrice) || 0,
        previousPurchaseId: pdata.lastPurchaseId || null,
        total: quantity * buyPrice,
        note: note || "",
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        date: new Date().toISOString(),
      });
      return { id: purchRef.id, total: quantity * buyPrice, productName: pdata.name, productId, quantity };
    });
    this.invalidateCache("products|");
    this.invalidateCache("stats|");
    try { await this.logActivity("تسجيل مشتريات", result.productName + " · " + quantity + " قطعة"); } catch (e) { console.warn("Activity log failed", e); }
    return result;
  },

  async deletePurchase(id) {
    const uid = Auth.uid();
    if (!uid) throw new Error("Not authenticated");
    const purchaseRef = this.col("purchases").doc(id);
    const purchaseSnap = await purchaseRef.get();
    if (!purchaseSnap.exists) throw new Error(t("operationNotFound"));
    const purchase = purchaseSnap.data();
    const productId = purchase.productId;
    if (!productId) throw new Error(t("restoreProductBeforeDelete"));

    // Legacy purchases have no chain marker. Do not remove one while a newer
    // purchase for the same product remains, because its average-cost baseline
    // cannot be reconstructed safely.
    const productRef = this.col("products").doc(productId);
    const legacyPurchases = !Object.prototype.hasOwnProperty.call(purchase, "previousBuyPrice");
    if (legacyPurchases) {
      const allPurchases = await this.getPurchases();
      const purchaseTime = new Date(purchase.date || 0).getTime();
      const hasNewer = allPurchases.some((p) => p.productId === productId && p.id !== id && new Date(p.date || 0).getTime() > purchaseTime);
      if (hasNewer) throw new Error(t("deleteNewerPurchaseFirst"));
    }

    return db.runTransaction(async (tx) => {
      const [pSnap, opSnap] = await Promise.all([tx.get(productRef), tx.get(purchaseRef)]);
      if (!opSnap.exists) throw new Error(t("operationNotFound"));
      if (!pSnap.exists) throw new Error(t("restoreProductBeforeDelete"));
      const pdata = pSnap.data();
      const op = opSnap.data();
      if (pdata.lastPurchaseId && pdata.lastPurchaseId !== id) {
        throw new Error(t("deleteNewerPurchaseFirst"));
      }
      const currentQty = Number(pdata.quantity) || 0;
      const quantity = Number(op.quantity) || 0;
      if (quantity <= 0 || currentQty < quantity) throw new Error(t("purchaseStockAlreadyUsed"));
      const updates = {
        quantity: currentQty - quantity,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      };
      if (Object.prototype.hasOwnProperty.call(op, "previousBuyPrice")) {
        updates.buyPrice = Number(op.previousBuyPrice) || 0;
        updates.lastPurchaseId = op.previousPurchaseId || firebase.firestore.FieldValue.delete();
      }
      tx.update(productRef, updates);
      tx.delete(purchaseRef);
      return { legacy: !Object.prototype.hasOwnProperty.call(op, "previousBuyPrice"), productId,
        productName: op.productName || productId, quantity };
    });
  },

  async getPurchases(fromDate, toDate) {
    const snap = await this.col("purchases").orderBy("date", "desc").get();
    let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (fromDate) {
      const f = new Date(fromDate).getTime();
      list = list.filter((s) => new Date(s.date).getTime() >= f);
    }
    if (toDate) {
      const tEnd = new Date(toDate);
      tEnd.setHours(23, 59, 59, 999);
      list = list.filter((s) => new Date(s.date).getTime() <= tEnd.getTime());
    }
    return list;
  },

  // ---- Expenses ----
  async addExpense(data, branchId = null) {
    const payload = {
      name: String(data.name || "").trim(),
      amount: Number(data.amount) || 0,
      category: String(data.category || "").trim(),
      notes: String(data.notes || "").trim(),
      date: data.date || new Date().toISOString(),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    };
    if (!payload.name || payload.amount <= 0) throw new Error(t("required"));
    const ref = await this.col("expenses", branchId).add(payload);
    return { id: ref.id, ...payload };
  },

  async deleteExpense(id) {
    await this.col("expenses").doc(id).delete();
  },

  async getExpenses(fromDate, toDate) {
    const snap = await this.col("expenses").orderBy("date", "desc").get();
    let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (fromDate) {
      const f = new Date(fromDate).getTime();
      list = list.filter((s) => new Date(s.date).getTime() >= f);
    }
    if (toDate) {
      const tEnd = new Date(toDate);
      tEnd.setHours(23, 59, 59, 999);
      list = list.filter((s) => new Date(s.date).getTime() <= tEnd.getTime());
    }
    return list;
  },

  // Deduct the current outstanding customer debt from net profit until it is paid.
  async getOutstandingDebtTotal(branchId = null) {
    if (!Auth.uid()) throw new Error("Not authenticated");
    const userRef = db.collection("users").doc(Auth.uid());
    if (Auth.role === "worker") {
      if (!Auth.branchId) return 0;
      const snap = await userRef.collection("branches").doc(Auth.branchId).collection("customerDebts").get();
      return snap.docs.reduce((sum, doc) => sum + Math.max(0, Number(doc.data().remainingAmount ?? doc.data().originalAmount ?? 0) || 0), 0);
    }
    if (branchId) {
      const snap = await userRef.collection("branches").doc(branchId).collection("customerDebts").get();
      return snap.docs.reduce((sum, doc) => sum + Math.max(0, Number(doc.data().remainingAmount ?? doc.data().originalAmount ?? 0) || 0), 0);
    }
    const branches = await userRef.collection("branches").get();
    let total = 0;
    for (const branch of branches.docs) {
      if ((branch.data() || {}).active === false) continue;
      const snap = await branch.ref.collection("customerDebts").get();
      total += snap.docs.reduce((sum, doc) => sum + Math.max(0, Number(doc.data().remainingAmount ?? doc.data().originalAmount ?? 0) || 0), 0);
    }
    const legacy = await userRef.collection("customerDebts").get();
    total += legacy.docs.reduce((sum, doc) => sum + Math.max(0, Number(doc.data().remainingAmount ?? doc.data().originalAmount ?? 0) || 0), 0);
    return total;
  },

  // Manager dashboard totals across all branches; no active branch selection is required.
  async getManagerDashboardStats() {
    if (Auth.role !== "manager" || !Auth.uid()) throw new Error("لوحة المتجر متاحة للمدير فقط");
    const branchesSnap = await db.collection("users").doc(Auth.uid()).collection("branches").get();
    const result = { products: [], sales: [], totalProducts: 0, totalStock: 0, stockCost: 0, stockValue: 0, lowStockCount: 0, totalSales: 0, netProfit: 0 };
    for (const branchDoc of branchesSnap.docs) {
      const branchData = branchDoc.data() || {};
      if (branchData.active === false) continue;
      const [productsSnap, salesSnap, expensesSnap] = await Promise.all([
        branchDoc.ref.collection("products").get(),
        branchDoc.ref.collection("sales").get(),
        branchDoc.ref.collection("expenses").get()
      ]);
      const products = await Costs.products(productsSnap.docs.map(d => ({ id: d.id, ...d.data(), branchId: branchDoc.id, branchName: branchData.name || branchDoc.id })), branchDoc.id);
      const sales = await Costs.sales(salesSnap.docs.map(d => ({ id: d.id, ...d.data(), branchId: branchDoc.id, branchName: branchData.name || branchDoc.id })), branchDoc.id);
      const expenses = expensesSnap.docs.map(d => d.data());
      result.products.push(...products);
      result.sales.push(...sales);
      result.totalProducts += products.length;
      result.totalStock += products.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0);
      result.stockCost += products.reduce((sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.buyPrice) || 0), 0);
      result.stockValue += products.reduce((sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.sellPrice) || 0), 0);
      result.lowStockCount += products.filter(p => (Number(p.quantity) || 0) <= (p.minStock ?? 5)).length;
      const salesTotal = sales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
      const costsTotal = sales.reduce((sum, s) => sum + (Number(s.cost) || 0), 0);
      const expensesTotal = expenses.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
      result.totalSales += salesTotal;
      result.netProfit += salesTotal - costsTotal - expensesTotal;
    }
    result.outstandingDebts = await this.getOutstandingDebtTotal();
    result.netProfit -= result.outstandingDebts;
    result.sales.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
    return result;
  },

  // Manager-only daily summary across active branches; costs stay behind Costs.sales().
  async getManagerDailyOverview() {
    if (Auth.role !== "manager" || !Auth.uid()) throw new Error("ملخص اليوم متاح للمدير فقط");
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const end = start + 24 * 60 * 60 * 1000;
    const dateLabel = now.toLocaleDateString("ar-DZ", { year: "numeric", month: "long", day: "numeric" });
    const branchesSnap = await db.collection("users").doc(Auth.uid()).collection("branches").get();
    const branches = [];
    let salesTotal = 0, expensesTotal = 0, costTotal = 0, invoices = 0, units = 0, missingCostInvoices = 0;
    for (const branchDoc of branchesSnap.docs) {
      const branchData = branchDoc.data() || {};
      if (branchData.active === false) continue;
      const [salesSnap, expensesSnap] = await Promise.all([
        branchDoc.ref.collection("sales").get(),
        branchDoc.ref.collection("expenses").get()
      ]);
      const rawSales = salesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      const todaySales = rawSales.filter(s => {
        const stamp = new Date(s.date || s.createdAt?.toDate?.() || 0).getTime();
        return Number.isFinite(stamp) && stamp >= start && stamp < end;
      });
      const pricedSales = await Costs.sales(todaySales, branchDoc.id);
      const todayExpenses = expensesSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => {
        const stamp = new Date(x.date || x.createdAt?.toDate?.() || 0).getTime();
        return Number.isFinite(stamp) && stamp >= start && stamp < end;
      });
      const branchSales = todaySales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
      const branchUnits = todaySales.reduce((sum, s) => sum + (s.items || []).reduce((n, item) => n + (Number(item.quantity) || 0), 0), 0);
      const branchExpenses = todayExpenses.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
      for (const sale of pricedSales) {
        if (Number.isFinite(Number(sale.cost))) costTotal += Number(sale.cost);
        else missingCostInvoices++;
      }
      salesTotal += branchSales; expensesTotal += branchExpenses;
      invoices += todaySales.length; units += branchUnits;
      branches.push({ id: branchDoc.id, name: branchData.name || branchDoc.id, invoices: todaySales.length, units: branchUnits, sales: branchSales, expenses: branchExpenses });
    }
    const gross = salesTotal - costTotal;
    return {
      dateLabel, sales: salesTotal, expenses: expensesTotal, invoices, units, gross,
      net: missingCostInvoices ? null : gross - expensesTotal,
      missingCostInvoices,
      branches: branches.sort((a, b) => b.sales - a.sales)
    };
  },

  // ---- Manager overview: read statistics for a specific branch without
  // changing the currently selected branch. This keeps the manager page
  // independent from the branch workspace.
  async getStatsForBranch(branchId) {
    const uid = Auth.uid();
    if (!uid || !branchId) throw new Error(t("selectBranchRequired"));
    const branchRef = db.collection("users").doc(uid).collection("branches").doc(branchId);
    const [productsSnap, salesSnap, purchasesSnap, expensesSnap] = await Promise.all([
      branchRef.collection("products").get(),
      branchRef.collection("sales").get(),
      branchRef.collection("purchases").get(),
      branchRef.collection("expenses").get(),
    ]);
    const products = await Costs.products(productsSnap.docs.map(d => ({ id: d.id, ...d.data() })), branchId);
    const sales = await Costs.sales(salesSnap.docs.map(d => ({ id: d.id, ...d.data() })), branchId);
    const purchases = await Costs.purchases(purchasesSnap.docs.map(d => ({ id: d.id, ...d.data() })), branchId);
    const expenses = expensesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const totalStock = products.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0);
    const totalSales = sales.reduce((sum, x) => sum + (Number(x.total) || 0), 0);
    const costOfGoods = sales.reduce((sum, x) => sum + (Number(x.cost) || 0), 0);
    const totalPurchases = purchases.reduce((sum, x) => sum + (Number(x.total) || 0), 0);
    const totalExpenses = expenses.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
    const grossProfit = totalSales - costOfGoods;
    const outstandingDebts = await this.getOutstandingDebtTotal(branchId);
    return {
      totalProducts: products.length, totalStock, totalSales, totalPurchases,
      totalExpenses, costOfGoods, grossProfit, outstandingDebts, netProfit: grossProfit - totalExpenses - outstandingDebts,
      lowStockCount: products.filter(p => (Number(p.quantity) || 0) <= (p.minStock ?? 5)).length,
    };
  },

  // ---- Dashboard Stats ----
  async getStats() {
    const branchId = (Auth.role === "worker" ? Auth.branchId : null) || (typeof Branches !== "undefined" ? Branches.activeId : null) || "none";
    const key = this._cacheKey(["stats", Auth.uid(), branchId]);
    return this._cachedRead(key, async () => {
      const [products, sales, expenses] = await Promise.all([
        this.getProducts(),
        this.getSales(),
        this.getExpenses(),
      ]);

      const totalProducts = products.length;
      const totalStock = products.reduce((s, p) => s + (p.quantity || 0), 0);
      const stockCost = products.reduce((s, p) => s + (p.quantity || 0) * (p.buyPrice || 0), 0);
      const stockValue = products.reduce((s, p) => s + (p.quantity || 0) * (p.sellPrice || 0), 0);
      const lowStockCount = products.filter((p) => (p.quantity || 0) <= (p.minStock ?? 5)).length;

      const totalSales = sales.reduce((s, x) => s + (x.total || 0), 0);
      const totalCost = sales.reduce((s, x) => s + (x.cost || 0), 0);
      const totalExpenses = expenses.reduce((s, x) => s + (x.amount || 0), 0);
      const outstandingDebts = await this.getOutstandingDebtTotal(branchId === "none" ? null : branchId);
      const netProfit = totalSales - totalCost - totalExpenses - outstandingDebts;

      return {
        totalProducts,
        totalStock,
        stockCost,
        stockValue,
        totalSales,
        totalCost,
        totalExpenses,
        outstandingDebts,
        netProfit,
        lowStockCount,
        products,
        sales,
        expenses,
      };
    });
  },
};
