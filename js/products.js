/**
 * StockPro - Products Module
 */
const Products = {
  list: [],
  editingId: null,
  imageData: "",
  returnToManager: false,

  async load() {
    UI.showLoading(true);
    try {
      this.list = await Database.getProducts();
      this.render();
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      UI.showLoading(false);
    }
  },

  render() {
    const search = (document.getElementById("product-search")?.value || "").toLowerCase().trim();
    const cat = document.getElementById("product-category-filter")?.value || "";
    const stockFilter = document.getElementById("product-stock-filter")?.value || "all";
    let filtered = this.list;
    if (search) {
      filtered = filtered.filter(
        (p) =>
          (p.name || "").toLowerCase().includes(search) ||
          (p.sku || "").toLowerCase().includes(search) ||
          (p.barcode || "").toLowerCase().includes(search) ||
          (p.category || "").toLowerCase().includes(search)
      );
    }
    if (cat) filtered = filtered.filter((p) => p.category === cat);
    if (stockFilter === "low") {
      filtered = filtered.filter((p) => (Number(p.quantity) || 0) > 0 && (Number(p.quantity) || 0) <= (p.minStock ?? 5));
    } else if (stockFilter === "out") {
      filtered = filtered.filter((p) => (Number(p.quantity) || 0) <= 0);
    } else if (stockFilter === "ok") {
      filtered = filtered.filter((p) => (Number(p.quantity) || 0) > (p.minStock ?? 5));
    }

    // categories
    const cats = [...new Set(this.list.map((p) => p.category).filter(Boolean))].sort();
    const sel = document.getElementById("product-category-filter");
    if (sel) {
      const cur = sel.value;
      sel.innerHTML = `<option value="">${t("allCategories")}</option>` + cats.map((c) => `<option value="${UI.esc(c)}">${UI.esc(c)}</option>`).join("");
      sel.value = cur;
    }

    const countEl = document.getElementById("product-results-count");
    if (countEl) countEl.textContent = filtered.length + " / " + this.list.length;

    const grid = document.getElementById("products-grid");
    if (!grid) return;
    if (!filtered.length) {
      grid.innerHTML = UI.emptyState(t("noProducts"), "📦");
      return;
    }
    grid.innerHTML = filtered
      .map((p) => {
        const low = (p.quantity || 0) <= (p.minStock ?? 5);
        const canViewCost = Auth.role !== "worker" || Auth.permissions.viewPurchasePrice === true;
        const canEdit = Auth.role !== "worker" || Auth.permissions.editProducts === true;
        const canDelete = Auth.role !== "worker" || Auth.permissions.deleteProducts === true;
        return `
        <div class="card product-card ${low ? "low-stock" : ""}">
          <div class="product-img">
            ${p.image ? `<img src="${p.image}" alt="">` : `<div class="img-placeholder">📦</div>`}
          </div>
          <div class="product-body">
            <h3>${UI.esc(p.name)}</h3>
            <div class="meta">
              ${p.sku ? `<span>SKU: ${UI.esc(p.sku)}</span>` : ""}
              ${p.barcode ? `<span> ${t("barcode")}: ${UI.esc(p.barcode)}</span>` : ""}
              ${p.category ? `<span class="badge">${UI.esc(p.category)}</span>` : ""}
            </div>
            <div class="prices">
              ${canViewCost ? `<span class="buy">${t("buyPrice")}: ${UI.money(p.buyPrice)}</span>` : ""}
              <span class="sell">${t("sellPrice")}: ${UI.money(p.sellPrice)}</span>
            </div>
            <div class="qty ${low ? "danger" : ""}">
              ${t("quantity")}: <strong>${p.quantity || 0}</strong> ${t("units")}
              ${low ? `<span class="badge danger">${t("lowStock")}</span>` : ""}
            </div>
            <div class="card-actions">
              ${canEdit ? `<button class="btn btn-sm btn-primary" onclick="Products.openForm('${p.id}')">${t("editProduct")}</button>` : ""}
              ${canDelete ? `<button class="btn btn-sm btn-danger" onclick="Products.remove('${p.id}')">${t("delete")}</button>` : ""}
            </div>
          </div>
        </div>`;
      })
      .join("");
  },

  openForm(id) {
    if (Auth.role === "worker" && !(id ? Auth.permissions.editProducts : Auth.permissions.createProducts)) {
      UI.toast("ليس لديك صلاحية لإضافة أو تعديل المنتجات", "error"); return;
    }
    this.editingId = id || null;
    this.imageData = "";
    const modal = document.getElementById("product-modal");
    const form = document.getElementById("product-form");
    form.reset();
    document.getElementById("product-image-preview").innerHTML = "";
    document.getElementById("product-modal-title").textContent = id ? t("editProduct") : t("addProduct");
    const branchWrap = document.getElementById("product-target-branch-wrap");
    const buyInput = form.elements.buyPrice;
    const buyGroup = buyInput?.closest(".form-group");
    const canSetCost = Auth.role !== "worker" || (id ? Auth.permissions.editPurchasePrice === true : Auth.permissions.setPurchasePrice === true);
    if (buyGroup) buyGroup.style.display = canSetCost ? "" : "none";
    if (buyInput) { buyInput.disabled = !canSetCost; buyInput.required = canSetCost; }
    const quantityInput = form.elements.quantity;
    if (quantityInput) quantityInput.disabled = Auth.role === "worker" && !Auth.permissions.adjustStock;
    const branchSelect = document.getElementById("product-target-branch");
    const activeBranches = (Branches.items || []).filter(b => b.active !== false);
    if (branchSelect) {
      branchSelect.innerHTML = activeBranches.map(b => `<option value="${UI.esc(b.id)}">${UI.esc(b.name)}</option>`).join("");
      branchSelect.value = Branches.activeId || (activeBranches[0] && activeBranches[0].id) || "";
      branchSelect.disabled = !!id;
    }
    if (branchWrap) branchWrap.style.display = id ? "none" : "block";

    if (id) {
      const p = this.list.find((x) => x.id === id);
      if (p) {
        form.name.value = p.name || "";
        form.sku.value = p.sku || "";
        form.barcode.value = p.barcode || "";
        form.category.value = p.category || "";
        form.quantity.value = p.quantity ?? 0;
        form.buyPrice.value = p.buyPrice ?? 0;
        form.sellPrice.value = p.sellPrice ?? 0;
        form.description.value = p.description || "";
        form.minStock.value = p.minStock ?? 5;
        if (form.expiryDate) form.expiryDate.value = /^\d{4}-\d{2}-\d{2}$/.test(p.expiryDate || "") ? p.expiryDate : "";
        this.imageData = p.image || "";
        if (p.image) {
          document.getElementById("product-image-preview").innerHTML = `<img src="${p.image}" alt="">`;
        }
      }
    }
    modal.classList.add("open");
    // Ready for a Bluetooth or USB-OTG keyboard-style scanner when adding/editing.
    setTimeout(() => document.getElementById("product-barcode")?.focus(), 80);
  },

  closeForm() {
    document.getElementById("product-modal").classList.remove("open");
    this.editingId = null;
    this.imageData = "";
    if (this.returnToManager) {
      this.returnToManager = false;
      App.showPage("branches");
    }
  },

  onImageChange(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 800 * 1024) {
      UI.toast("الصورة كبيرة جداً (حد أقصى 800KB) / Image too large (max 800KB)", "error");
      input.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.imageData = reader.result;
      document.getElementById("product-image-preview").innerHTML = `<img src="${reader.result}" alt="">`;
    };
    reader.readAsDataURL(file);
  },

  async save(e) {
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector('[type="submit"]');
    if (btn.disabled) return;
    btn.disabled = true;
    const data = {
      name: form.name.value,
      sku: form.sku.value,
      barcode: form.barcode.value,
      category: form.category.value,
      quantity: form.quantity.value,
      buyPrice: (Auth.role !== "worker" || (this.editingId ? Auth.permissions.editPurchasePrice : Auth.permissions.setPurchasePrice)) ? form.buyPrice.value : undefined,
      sellPrice: form.sellPrice.value,
      description: form.description.value,
      minStock: form.minStock.value,
      expiryDate: form.expiryDate?.value || "",
      image: this.imageData,
    };
    try {
      const targetBranchId = this.editingId ? Branches.activeId : document.getElementById("product-target-branch")?.value;
      if (!this.editingId && !targetBranchId) throw new Error(t("selectBranchRequired"));
      const cleanBarcode = String(data.barcode || "").trim();
      if (cleanBarcode) {
        const duplicate = await Database.findByBarcode(cleanBarcode, targetBranchId);
        if (duplicate && duplicate.id !== this.editingId) {
          UI.toast(t("barcodeExists"), "error");
          form.barcode.focus();
          return;
        }
      }
      if (this.editingId) {
        await Database.updateProduct(this.editingId, data);
      } else {
        await Database.addProduct(data, targetBranchId);
      }
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(await Database.getProducts());
      UI.toast(t("saved"), "success");
      const returnToManager = this.returnToManager;
      this.returnToManager = false;
      document.getElementById("product-modal").classList.remove("open");
      this.editingId = null;
      this.imageData = "";
      if (returnToManager) await App.showPage("branches");
      else await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    } finally {
      btn.disabled = false;
    }
  },

  async remove(id) {
    if (Auth.role === "worker" && !Auth.permissions.deleteProducts) { UI.toast("ليس لديك صلاحية حذف المنتجات", "error"); return; }
    if (!confirm(t("confirmDelete"))) return;
    try {
      await Database.deleteProduct(id);
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(await Database.getProducts());
      UI.toast(t("deleted"), "success");
      await this.load();
      if (typeof Dashboard !== "undefined") Dashboard.refresh();
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    }
  },

  async scanBarcode(target = "product") {
    const resultEl = document.getElementById("barcode-result");
    const readerEl = document.getElementById("barcode-reader");
    if (!readerEl) return;
    if (typeof Html5Qrcode === "undefined") {
      UI.toast(t("scannerUnavailable"), "error");
      return;
    }
    this.scanTarget = target;
    document.getElementById("scanner-modal").classList.add("open");
    if (resultEl) resultEl.textContent = t("cameraStarting");

    if (this._scanner) {
      try { await this._scanner.stop(); } catch (_) {}
      try { this._scanner.clear(); } catch (_) {}
      this._scanner = null;
    }

    this._scanner = new Html5Qrcode("barcode-reader");
    try {
      await this._scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 250, height: 150 } },
        async (decoded) => {
          const code = String(decoded || "").trim();
          if (!code) return;
          await this.stopScanner();

          // When scanning from the product form, put the code directly into its field.
          if (target === "product" && document.getElementById("product-modal")?.classList.contains("open")) {
            const input = document.getElementById("product-barcode");
            if (input) {
              input.value = code;
              input.dispatchEvent(new Event("input", { bubbles: true }));
              input.focus();
            }
            UI.toast(t("barcodeCaptured"), "success");
            return;
          }

          if (typeof Sales !== "undefined" && document.getElementById("sales-page")?.classList.contains("active")) {
            await Sales.handleBarcodeInput(code);
            return;
          }
          const product = await Database.findByBarcode(code);
          if (product) {
            UI.toast(product.name, "success");
            const s = document.getElementById("product-search");
            if (s) { s.value = code; this.render(); }
          } else {
            UI.toast(t("barcodeNotFound") + ": " + code, "error");
          }
        },
        () => {}
      );
      if (resultEl) resultEl.textContent = t("cameraAim");
    } catch (e) {
      UI.toast(t("cameraError"), "error");
      console.error(e);
      await this.stopScanner();
    }
  },

  async stopScanner() {
    if (this._scanner) {
      try { await this._scanner.stop(); } catch (_) {}
      try { this._scanner.clear(); } catch (_) {}
      this._scanner = null;
    }
    document.getElementById("scanner-modal")?.classList.remove("open");
  },
};
