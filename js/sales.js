/**
 * StockPro - Sales & Purchases & Expenses Modules
 */
const Sales = {
  cart: [],
  history: [],
  barcodeInputTimer: null,

  async load() {
    UI.showLoading(true);
    try {
      this.history = await Database.getSales();
      await this.fillProductSelect();
      this.renderCart();
      this.renderHistory();
      this.renderArchive();
      // Keep the scanner-ready field active for Bluetooth and USB-OTG keyboard scanners.
      const barcodeInput = document.getElementById("sale-barcode-input");
      if (barcodeInput) { barcodeInput.value = ""; barcodeInput.focus(); }
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      UI.showLoading(false);
    }
  },

  async fillProductSelect() {
    const products = await Database.getProducts();
    Products.list = products;
    const sel = document.getElementById("sale-product");
    if (!sel) return;
    sel.innerHTML =
      `<option value="">${t("selectProduct")}</option>` +
      products
        .filter((p) => (p.quantity || 0) > 0)
        .map(
          (p) =>
            `<option value="${p.id}" data-price="${p.sellPrice}" data-buy="${p.buyPrice}" data-qty="${p.quantity}" data-name="${UI.esc(p.name)}">${UI.esc(p.name)} (${p.quantity}) — ${UI.money(p.sellPrice)}</option>`
        )
        .join("");
  },

  queueBarcodeInput(input) {
    if (this.barcodeInputTimer) clearTimeout(this.barcodeInputTimer);
    // Most keyboard-wedge scanners type the whole code rapidly; process it even
    // when the device is not configured to append Enter.
    this.barcodeInputTimer = setTimeout(() => {
      if (input && input.value.trim().length >= 4) this.handleBarcodeInput(input.value);
    }, 350);
  },

  async handleBarcodeInput(rawCode) {
    if (this.barcodeInputTimer) { clearTimeout(this.barcodeInputTimer); this.barcodeInputTimer = null; }
    const input = document.getElementById("sale-barcode-input");
    const code = String(rawCode || "").trim();
    if (input) input.value = "";
    if (!code) { input?.focus(); return; }

    try {
      const product = await Database.findByBarcode(code);
      if (!product) {
        UI.toast(t("barcodeNotFound") + ": " + code, "error");
        input?.focus();
        return;
      }
      if ((Number(product.quantity) || 0) <= 0) {
        UI.toast(t("insufficientStock"), "error");
        input?.focus();
        return;
      }
      // Ensure the scanned product's own price is used, then add it to the cart.
      const select = document.getElementById("sale-product");
      if (select) select.value = product.id;
      const price = document.getElementById("sale-price");
      if (price) price.value = product.sellPrice || 0;
      const qty = document.getElementById("sale-qty");
      if (qty && (!Number(qty.value) || Number(qty.value) < 1)) qty.value = 1;
      this.addToCart(product.id, 1);
      UI.toast(product.name, "success");
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      if (input) { input.value = ""; input.focus(); }
    }
  },

  onProductChange() {
    const sel = document.getElementById("sale-product");
    const opt = sel.options[sel.selectedIndex];
    const priceEl = document.getElementById("sale-price");
    if (opt && opt.value) {
      priceEl.value = opt.dataset.price || 0;
    }
    this.updateLineTotal();
  },

  updateLineTotal() {
    const qty = Number(document.getElementById("sale-qty")?.value) || 0;
    const price = Number(document.getElementById("sale-price")?.value) || 0;
    const el = document.getElementById("sale-line-total");
    if (el) el.textContent = UI.money(qty * price);
  },

  addToCart(productId, qty) {
    const products = Products.list || [];
    let p = products.find((x) => x.id === productId);
    if (!productId) {
      const sel = document.getElementById("sale-product");
      productId = sel?.value;
      p = products.find((x) => x.id === productId);
      qty = Number(document.getElementById("sale-qty")?.value) || 1;
    }
    if (!p) { UI.toast(t("selectProduct"), "error"); return; }
    if (ExpiryProducts.isExpired(p.expiryDate)) { UI.toast("⛔ لا يمكن إضافة «" + p.name + "» إلى السلة: المنتج منتهي الصلاحية (" + p.expiryDate + ").", "error"); return; }
    qty = Number(qty) || 1;
    if (qty <= 0) return;
    const existing = this.cart.find((c) => c.productId === p.id);
    const already = existing ? existing.quantity : 0;
    if (already + qty > (p.quantity || 0)) {
      UI.toast(t("insufficientStock") + ` (${p.quantity})`, "error");
      return;
    }
    const price = Number(document.getElementById("sale-price")?.value) || p.sellPrice || 0;
    if (existing) {
      existing.quantity += qty;
      existing.sellPrice = price;
    } else {
      this.cart.push({
        productId: p.id,
        name: p.name,
        quantity: qty,
        sellPrice: price,
        buyPrice: p.buyPrice || 0,
      });
    }
    this.renderCart();
  },

  removeFromCart(idx) {
    this.cart.splice(idx, 1);
    this.renderCart();
  },

  clearCart() {
    this.cart = [];
    this.pending = null;
    this.renderCart();
  },

  renderCart() {
    const el = document.getElementById("sale-cart");
    if (!el) return;
    if (!this.cart.length) {
      el.innerHTML = `<p class="muted">${t("emptyCart")}</p>`;
      document.getElementById("sale-cart-total").textContent = UI.money(0);
      return;
    }
    el.innerHTML = this.cart
      .map(
        (c, i) => `
      <div class="cart-item">
        <div>
          <strong>${UI.esc(c.name)}</strong>
          <span class="muted">${c.quantity} × ${UI.money(c.sellPrice)}</span>
        </div>
        <div class="cart-item-right">
          <strong>${UI.money(c.quantity * c.sellPrice)}</strong>
          <button class="btn btn-sm btn-danger" onclick="Sales.removeFromCart(${i})">${t("remove")}</button>
        </div>
      </div>`
      )
      .join("");
    const total = this.cart.reduce((s, c) => s + c.quantity * c.sellPrice, 0);
    document.getElementById("sale-cart-total").textContent = UI.money(total);
  },

  async record(e) {
    if (e) e.preventDefault();
    const btn = document.getElementById("btn-record-sale");
    if (btn?.disabled) return;
    if (!this.cart.length) {
      UI.toast(t("emptyCart"), "error");
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const expiredItem = this.cart.find(item => { const p = (Products.list || []).find(product => product.id === item.productId); return p && ExpiryProducts.isExpired(p.expiryDate); });
      if (expiredItem) throw new Error("⛔ لا يمكن إتمام البيع: «" + expiredItem.name + "» منتهي الصلاحية.");
      // المعرف نفسه عند إعادة محاولة السلة نفسها
      const signature = JSON.stringify(this.cart.map((c) => [c.productId, c.quantity, c.sellPrice]));
      if (this.pending?.signature !== signature) this.pending = { signature, id: Database.col("sales").doc().id };
      const savedSale = await Database.addSale(this.cart, "", this.pending.id);
      this.pending = null;
      const telegramSent = await TelegramAlert.check(savedSale);
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(await Database.getProducts());
      UI.toast(t("saleRecorded") + (savedSale.invoiceNo ? ` — ${savedSale.invoiceNo}` : ""), "success");
      if (!telegramSent) UI.toast("تم حفظ البيع، لكن لم يصل إشعار Telegram: " + (TelegramAlert.lastError || "تعذّر الإرسال"), "error");
      this.clearCart();
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  renderHistory() {
    const el = document.getElementById("sales-history");
    if (!el) return;
    if (!this.history.length) {
      el.innerHTML = `<p class="muted">${t("noData")}</p>`;
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>رقم الفاتورة</th>
              <th>${t("date")}</th>
              <th>${t("items")}</th>
              <th>${t("total")}</th>
              <th>${t("profit")}</th>
              <th>${t("actions")}</th>
            </tr>
          </thead>
          <tbody>
            ${this.history
              .slice(0, 50)
              .map(
                (s) => `
              <tr>
                <td><strong>${UI.esc(s.invoiceNo || ("SP-" + String(s.id).slice(0,8).toUpperCase()))}</strong></td>
                <td>${UI.formatDate(s.date)}</td>
                <td>${(s.items || []).map((i) => UI.esc(i.name) + " ×" + i.quantity).join(", ")}</td>
                <td>${UI.money(s.total)}</td>
                <td class="${(s.profit || 0) >= 0 ? "text-success" : "text-danger"}">${s.profit === undefined ? "—" : UI.money(s.profit)}</td>
                <td>
                  <button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${s.id}','pdf')">PDF</button>
                  <button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${s.id}','png')">PNG</button>
                  <button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${s.id}','print')">طباعة</button>
                  <button class="btn btn-sm btn-outline" onclick="StockProExport.shareInvoice('${s.id}')">مشاركة</button>
                  <button class="btn btn-sm btn-danger" onclick="Sales.deleteOperation('${s.id}')">${t("delete")}</button>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  },

  clearArchiveFilters() {
    ["invoice-archive-search", "invoice-archive-from", "invoice-archive-to"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    this.renderArchive();
  },

  renderArchive() {
    const el = document.getElementById("invoice-archive-results");
    if (!el) return;
    const query = (document.getElementById("invoice-archive-search")?.value || "").trim().toLocaleLowerCase();
    const fromValue = document.getElementById("invoice-archive-from")?.value || "";
    const toValue = document.getElementById("invoice-archive-to")?.value || "";
    const from = fromValue ? new Date(fromValue + "T00:00:00") : null;
    const to = toValue ? new Date(toValue + "T23:59:59.999") : null;

    const matches = (this.history || []).filter((sale) => {
      const invoice = String(sale.invoiceNo || ("SP-" + String(sale.id).slice(0, 8).toUpperCase())).toLocaleLowerCase();
      const productNames = (sale.items || []).map((item) => String(item.name || "")).join(" ").toLocaleLowerCase();
      const date = sale.date ? new Date(sale.date) : null;
      const queryMatch = !query || invoice.includes(query) || productNames.includes(query);
      const fromMatch = !from || (date && !Number.isNaN(date.getTime()) && date >= from);
      const toMatch = !to || (date && !Number.isNaN(date.getTime()) && date <= to);
      return queryMatch && fromMatch && toMatch;
    });

    const count = document.getElementById("invoice-archive-count");
    if (count) count.textContent = `عدد الفواتير: ${matches.length}`;
    if (!matches.length) {
      el.innerHTML = UI.emptyState("لا توجد فواتير مطابقة لبحثك.", "🧾");
      return;
    }

    el.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead><tr><th>رقم الفاتورة</th><th>التاريخ</th><th>المنتجات</th><th>الإجمالي</th><th>الإجراءات</th></tr></thead>
          <tbody>${matches.map((sale) => {
            const invoiceNo = sale.invoiceNo || ("SP-" + String(sale.id).slice(0, 8).toUpperCase());
            const items = (sale.items || []).map((item) => `${UI.esc(item.name)} ×${Number(item.quantity) || 0}`).join("، ");
            return `<tr>
              <td><strong>${UI.esc(invoiceNo)}</strong></td>
              <td>${UI.formatDate(sale.date)}</td>
              <td>${items || "-"}</td>
              <td>${UI.money(sale.total)}</td>
              <td>
                <button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${sale.id}','pdf')">PDF</button>
                <button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${sale.id}','png')">PNG</button>
                <button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${sale.id}','print')">طباعة</button>
                <button class="btn btn-sm btn-outline" onclick="StockProExport.shareInvoice('${sale.id}')">مشاركة</button>
              </td>
            </tr>`;
          }).join("")}</tbody>
        </table>
      </div>`;
  },

  async deleteOperation(id) {
    if (!confirm(t("confirmDeleteSale"))) return;
    try {
      await Database.deleteSale(id);
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(await Database.getProducts());
      UI.toast(t("saleDeletedRestored"), "success");
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    }
  },
};

// ---- Purchases ----
const Purchases = {
  history: [],

  async load() {
    UI.showLoading(true);
    try {
      this.history = await Database.getPurchases();
      const products = await Database.getProducts();
      Products.list = products;
      const sel = document.getElementById("purchase-product");
      if (sel) {
        sel.innerHTML =
          `<option value="">${t("selectProduct")}</option>` +
          products
            .map((p) => `<option value="${p.id}" data-buy="${p.buyPrice ?? ""}">${UI.esc(p.name)}</option>`)
            .join("");
      }
      this.renderHistory();
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      UI.showLoading(false);
    }
  },

  onProductChange() {
    const sel = document.getElementById("purchase-product");
    const opt = sel.options[sel.selectedIndex];
    if (opt && opt.value) {
      document.getElementById("purchase-price").value = opt.dataset.buy || 0;
    }
    this.updateTotal();
  },

  updateTotal() {
    const qty = Number(document.getElementById("purchase-qty")?.value) || 0;
    const price = Number(document.getElementById("purchase-price")?.value) || 0;
    const el = document.getElementById("purchase-total");
    if (el) el.textContent = UI.money(qty * price);
  },

  async record(e) {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]');
    if (btn?.disabled) return;
    btn.disabled = true;
    try {
      const productId = document.getElementById("purchase-product").value;
      const qty = document.getElementById("purchase-qty").value;
      const price = document.getElementById("purchase-price").value;
      const note = document.getElementById("purchase-note")?.value || "";
      await Database.addPurchase(productId, qty, price, note);
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(await Database.getProducts());
      UI.toast(t("purchaseRecorded"), "success");
      e.target.reset();
      document.getElementById("purchase-total").textContent = UI.money(0);
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    } finally {
      btn.disabled = false;
    }
  },

  renderHistory() {
    const el = document.getElementById("purchases-history");
    if (!el) return;
    if (!this.history.length) {
      el.innerHTML = `<p class="muted">${t("noData")}</p>`;
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>${t("date")}</th>
              <th>${t("productName")}</th>
              <th>${t("quantity")}</th>
              <th>${t("purchasePrice")}</th>
              <th>${t("total")}</th>
              <th>${t("actions")}</th>
            </tr>
          </thead>
          <tbody>
            ${this.history
              .slice(0, 50)
              .map(
                (p) => `
              <tr>
                <td>${UI.formatDate(p.date)}</td>
                <td>${UI.esc(p.productName)}</td>
                <td>${p.quantity}</td>
                <td>${p.buyPrice === undefined ? "—" : UI.money(p.buyPrice)}</td>
                <td>${UI.money(p.total)}</td>
                <td><button class="btn btn-sm btn-danger" onclick="Purchases.deleteOperation('${p.id}')">${t("delete")}</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  },

  async deleteOperation(id) {
    if (!confirm(t("confirmDeletePurchase"))) return;
    try {
      const result = await Database.deletePurchase(id);
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(await Database.getProducts());
      UI.toast(result.legacy ? t("purchaseDeletedLegacy") : t("purchaseDeletedRestored"), "success");
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    }
  },
};

// ---- Expenses ----
const Expenses = {
  history: [],

  async load() {
    UI.showLoading(true);
    try {
      this.history = await Database.getExpenses();
      this.renderHistory();
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      UI.showLoading(false);
    }
  },

  async record(e) {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]');
    if (btn?.disabled) return;
    btn.disabled = true;
    try {
      await Database.addExpense({
        name: document.getElementById("expense-name").value,
        amount: document.getElementById("expense-amount").value,
        category: document.getElementById("expense-category").value,
        notes: document.getElementById("expense-notes").value,
        date: document.getElementById("expense-date").value
          ? new Date(document.getElementById("expense-date").value).toISOString()
          : new Date().toISOString(),
      });
      UI.toast(t("expenseRecorded"), "success");
      e.target.reset();
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    } finally {
      btn.disabled = false;
    }
  },

  async remove(id) {
    if (!confirm(t("confirmDelete"))) return;
    try {
      await Database.deleteExpense(id);
      UI.toast(t("deleted"), "success");
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    }
  },

  renderHistory() {
    const el = document.getElementById("expenses-history");
    if (!el) return;
    if (!this.history.length) {
      el.innerHTML = `<p class="muted">${t("noData")}</p>`;
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>${t("date")}</th>
              <th>${t("expenseName")}</th>
              <th>${t("category")}</th>
              <th>${t("amount")}</th>
              <th>${t("actions")}</th>
            </tr>
          </thead>
          <tbody>
            ${this.history
              .map(
                (x) => `
              <tr>
                <td>${UI.formatDate(x.date)}</td>
                <td>${UI.esc(x.name)}</td>
                <td>${UI.esc(x.category || "-")}</td>
                <td>${UI.money(x.amount)}</td>
                <td><button class="btn btn-sm btn-danger" onclick="Expenses.remove('${x.id}')">${t("delete")}</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  },
};
