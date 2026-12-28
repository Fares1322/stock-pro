/** StockPro - In-app stock alerts. Uses each product's existing minStock value. */
const StockAlerts = {
  filter: "all",
  products: [],

  // AppMint Push Tag automation: notify this install when stock first enters
  // a low/out-of-stock state. The tag is cleared after all products recover.
  async syncPushTag(products) {
    try {
      const bridge = (window.WebToApk && typeof window.WebToApk.setPushTag === "function")
        ? window.WebToApk
        : window.AppMint;
      if (!bridge || typeof bridge.setPushTag !== "function") return false;
      const hasLowStock = (products || []).some((p) =>
        Number(p.quantity || 0) <= Number(p.minStock ?? 5)
      );
      const nextState = hasLowStock ? "1" : "0";
      const key = `stockpro_push_stock_alert_${Auth.uid() || "guest"}`;
      const previous = localStorage.getItem(key);
      if (previous === nextState) return true;
      // Wait for the native bridge to finish before recording the state locally.
      // Some AppMint/WebToApk bridges return a Promise; treating it as an immediate
      // success can otherwise cache the state before the tag update is confirmed.
      const result = await Promise.resolve(
        bridge.setPushTag("stock_alert", hasLowStock ? "active" : "")
      );
      if (result === false) return false;
      localStorage.setItem(key, nextState);
      return true;
    } catch (e) {
      console.warn("StockPro: could not update AppMint stock alert tag", e);
      return false;
    }
  },

  async render(forceReload = false) {
    const list = document.getElementById("stock-alerts-list");
    if (!list) return;
    try {
      if (forceReload || !this.products.length) this.products = await Database.getProducts();
      await this.syncPushTag(this.products);
      const out = this.products.filter(p => Number(p.quantity || 0) <= 0);
      const low = this.products.filter(p => Number(p.quantity || 0) > 0 && Number(p.quantity || 0) <= Number(p.minStock ?? 5));
      const total = out.length + low.length;
      const badge = document.getElementById("nav-alert-count");
      if (badge) { badge.textContent = total; badge.classList.toggle("is-zero", total === 0); }
      const summary = document.getElementById("alerts-summary");
      if (summary) summary.innerHTML = `<span class="alert-pill danger">${UI.esc(t("outOfStockCount"))}: <b>${out.length}</b></span><span class="alert-pill warning">${UI.esc(t("lowStockCount"))}: <b>${low.length}</b></span>`;
      let rows = this.filter === "out" ? out : this.filter === "low" ? low : [...out, ...low];
      rows.sort((a,b) => Number(a.quantity || 0) - Number(b.quantity || 0));
      if (!rows.length) {
        list.innerHTML = `<div class="empty-state"><p>✅ ${UI.esc(t("noStockAlerts"))}</p></div>`;
        return;
      }
      list.innerHTML = `<div class="stock-alert-list">${rows.map(p => {
        const qty = Number(p.quantity || 0), threshold = Number(p.minStock ?? 5), isOut = qty <= 0;
        return `<div class="stock-alert-row ${isOut ? "out" : "low"}">
          <div class="stock-alert-main"><strong>${UI.esc(p.name || "-")}</strong><span class="badge ${isOut ? "danger" : "warning"}">${UI.esc(t(isOut ? "outOfStock" : "lowStockAlert"))}</span>
          <small>${UI.esc(t("alertThreshold"))}: ${threshold}</small></div>
          <div class="stock-alert-qty"><b>${qty}</b><small>${UI.esc(t("remainingQty"))}</small></div>
          <button class="btn btn-sm btn-primary" type="button" onclick="Products.openForm('${String(p.id).replace(/'/g,"\\'")}')">${UI.esc(t("editProduct"))}</button>
        </div>`;
      }).join("")}</div>`;
    } catch (e) { UI.toast(Auth.mapError(e), "error"); }
  },

  setFilter(filter) {
    this.filter = filter;
    document.querySelectorAll("[data-alert-filter]").forEach(b => b.classList.toggle("active", b.dataset.alertFilter === filter));
    this.render();
  }
};
