/* StockPro - Branch directory management (Phase 1) */
const Branches = {
  items: [],
  activeId: null,
  storageKey() { return "stockpro_active_branch_" + (Auth.uid() || "guest"); },
  async select(id) {
    // The branch selector also contains a dedicated route back to the central manager dashboard.
    if (id === "__manager__") {
      await App.showPage("dashboard");
      return;
    }
    const branch = this.items.find((b) => b.id === id && b.active !== false);
    if (!branch) return;
    this.activeId = branch.id;
    localStorage.setItem(this.storageKey(), branch.id);
    if (typeof Database !== "undefined" && Database.invalidateCache) {
      Database.invalidateCache("products|");
      Database.invalidateCache("sales|");
      Database.invalidateCache("stats|");
    }
    this.syncSelector();
    // Selecting a branch from the manager control centre opens its workspace.
    if (Auth.role === "manager" && (document.getElementById("branches-page")?.classList.contains("active") || document.getElementById("dashboard-page")?.classList.contains("active"))) {
      await App.showPage("products");
      return;
    }
    const activePage = document.querySelector(".page.active");
    if (!activePage) return;
    const page = activePage.id.replace(/-page$/, "");
    if (page === "products") await Products.load();
    else if (page === "sales") await Sales.load();
    else if (page === "archive") { Sales.history = await Database.getSales(); Sales.renderArchive(); }
    else if (page === "purchases") await Purchases.load();
    else if (page === "expenses") await Expenses.load();
    else if (page === "reports") await Reports.generate();
    else if (page === "dashboard") await Dashboard.refresh();
    UI.toast(t("branchSwitched"), "success");
  },
  syncSelector() {
    const el = document.getElementById("active-branch-select");
    if (!el) return;
    const active = this.items.filter((b) => b.active !== false);
    el.innerHTML = `<option value="__manager__">${UI.esc(t("managerReturn"))}</option>` + active.map((b) => `<option value="${UI.esc(b.id)}">${UI.esc(b.name)}</option>`).join("");
    // Show the manager option whenever the central branch overview is open.
    if (document.getElementById("branches-page")?.classList.contains("active") || document.getElementById("dashboard-page")?.classList.contains("active")) {
      el.value = "__manager__";
    } else if (this.activeId && active.some((b) => b.id === this.activeId)) {
      el.value = this.activeId;
    } else if (active.length) {
      this.activeId = active[0].id;
      localStorage.setItem(this.storageKey(), this.activeId);
      el.value = this.activeId;
    } else {
      this.activeId = null;
      el.value = "__manager__";
    }
  },
  openForm() {
    this.resetForm();
    document.getElementById("branch-modal")?.classList.add("open");
    setTimeout(() => document.getElementById("branch-name")?.focus(), 50);
  },
  closeForm() {
    document.getElementById("branch-modal")?.classList.remove("open");
    this.resetForm();
  },
  async load() {
    const host = document.getElementById("branches-list");
    if (!host) return;
    host.innerHTML = `<p class="muted">${UI.esc(t("loading"))}</p>`;
    try {
      this.items = await Database.getBranches();
      if (Auth.role === "worker") {
        this.activeId = Auth.branchId;
        this.syncSelector();
        const title = document.getElementById("page-title");
        if (title && this.items[0]) title.textContent = this.items[0].name;
        return;
      }
      const saved = localStorage.getItem(this.storageKey());
      this.activeId = this.items.some((b) => b.id === saved && b.active !== false) ? saved : null;
      this.syncSelector();
      await this.render();
      await this.loadCreatePage();
      await this.loadPerformance();
      if (typeof Employees !== "undefined") await Employees.load();
    } catch (err) {
      host.innerHTML = `<p class="text-danger">${UI.esc(Auth.mapError(err))}</p>`;
    }
  },
  async render() {
    const host = document.getElementById("branches-list");
    if (!host) return;
    const workers = Auth.role === "manager" ? await Auth.getEmployees().catch(() => []) : [];
    if (!this.items.length) { host.innerHTML = '<p class="muted">لا توجد فروع مسجلة. اضغط على ＋ أسفل الشاشة لإضافة أول فرع.</p>'; return; }
    host.innerHTML = this.items.map((b) => {
      const branchWorkers = workers.filter(w => w.branchId === b.id);
      return `<article class="branch-directory-card">
        <div class="branch-directory-head"><div><h3>${UI.esc(b.name)}</h3><small class="muted">${UI.esc(b.code || '')} ${b.location ? ' · '+UI.esc(b.location) : ''}</small></div><span class="branch-status ${b.active === false ? 'inactive' : 'active'}">${b.active === false ? 'موقوف' : 'نشط'}</span></div>
        <div class="branch-workers-head"><b>العمال (${branchWorkers.length})</b><button class="btn btn-primary btn-sm" type="button" onclick="Employees.openCreate('${b.id}')" ${b.active === false ? 'disabled' : ''}>＋ إضافة عامل</button></div>
        ${branchWorkers.length ? `<div class="branch-workers-list">${branchWorkers.map(w => `<div class="branch-worker-item"><div><b>${UI.esc(w.name || w.email || w.id)}</b><small class="muted">${UI.esc(w.email || '')} · ${w.active ? 'نشط' : 'موقوف'}</small></div><button class="btn btn-outline btn-sm" type="button" onclick="Employees.openPermissions('${w.id}')">تعديل</button></div>`).join('')}</div>` : '<p class="muted branch-empty-workers">لا يوجد عمال في هذا الفرع بعد.</p>'}
        <div class="branch-directory-actions"><button class="btn btn-outline btn-sm" type="button" onclick="Branches.edit('${b.id}')">تعديل الفرع</button><button class="btn btn-outline btn-sm" type="button" onclick="Branches.toggle('${b.id}')">${b.active === false ? 'تفعيل الفرع' : 'إيقاف الفرع'}</button></div>
      </article>`;
    }).join("");
    this.filter();
  },
  // البحث في بطاقات الفروع والعمال
  filter() {
    const q = arNorm(document.getElementById("employee-search")?.value);
    document.querySelectorAll("#branches-list .branch-directory-card").forEach((card) => {
      const branchHit = !q || arNorm(card.querySelector(".branch-directory-head")?.textContent).includes(q);
      let hits = 0;
      card.querySelectorAll(".branch-worker-item").forEach((w) => {
        const hit = branchHit || arNorm(w.querySelector("div")?.textContent).includes(q);
        w.style.display = hit ? "" : "none";
        if (hit) hits++;
      });
      card.style.display = branchHit || hits ? "" : "none";
    });
  },
  async loadCreatePage() {
    const host = document.getElementById("branch-create-list");
    if (!host) return;
    this.items = await Database.getBranches();
    host.innerHTML = this.items.length ? this.items.map(b => `<div class="list-item"><b>${UI.esc(b.name)}</b><span class="muted">${b.active === false ? 'موقوف' : 'نشط'}</span></div>`).join('') : '<p class="muted">لم تتم إضافة أي فرع بعد.</p>';
  },
  async loadPerformance(force = false) {
    if (Auth.role !== "manager") return;
    const host = document.getElementById("manager-performance-results");
    if (!host) return;
    if (!document.getElementById("manager-performance-from")?.value) {
      const now = new Date();
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      document.getElementById("manager-performance-from").value = localDate(first);
      document.getElementById("manager-performance-to").value = localDate(now);
    }
    if (!force && this.performanceSales) { this.renderPerformance(); return; }
    host.innerHTML = `<p class="muted">${UI.esc(t("loading"))}</p>`;
    try {
      this.performanceSales = await Database.getManagerSalesReports();
      this.renderPerformance();
    } catch (error) {
      host.innerHTML = `<p class="text-danger">${UI.esc(Auth.mapError(error))}</p>`;
    }
  },
  performanceRows() {
    const from = document.getElementById("manager-performance-from")?.value || "";
    const to = document.getElementById("manager-performance-to")?.value || "";
    const rows = (this.performanceSales || []).filter(s => {
      const time = new Date(s.date || 0).getTime();
      if (!Number.isFinite(time)) return false;
      if (from && time < new Date(from + "T00:00:00").getTime()) return false;
      if (to && time > new Date(to + "T23:59:59.999").getTime()) return false;
      return true;
    });
    const map = new Map();
    rows.forEach(s => {
      const branchId = s.branchId || "__unknown_branch__";
      const workerId = s.workerUid || "__unknown_worker__";
      const key = branchId + "::" + workerId;
      if (!map.has(key)) map.set(key, {
        branch: s.branchName || (branchId === "__unknown_branch__" ? "غير محدد" : branchId),
        worker: s.workerName || (workerId === "__unknown_worker__" ? "غير محدد" : workerId),
        invoices: 0, units: 0, total: 0
      });
      const item = map.get(key);
      item.invoices += 1;
      item.total += Number(s.total) || 0;
      item.units += (s.items || []).reduce((sum, x) => sum + (Number(x.quantity) || 0), 0);
    });
    return [...map.values()].sort((a, b) => a.branch.localeCompare(b.branch, "ar") || a.worker.localeCompare(b.worker, "ar"));
  },
  renderPerformance() {
    const host = document.getElementById("manager-performance-results");
    if (!host || Auth.role !== "manager" || !Array.isArray(this.performanceSales)) return;
    const from = document.getElementById("manager-performance-from")?.value || "";
    const to = document.getElementById("manager-performance-to")?.value || "";
    const rows = this.performanceRows();
    const totalInvoices = rows.reduce((sum, x) => sum + x.invoices, 0);
    const totalUnits = rows.reduce((sum, x) => sum + x.units, 0);
    const totalSales = rows.reduce((sum, x) => sum + x.total, 0);
    const missingWorkers = (this.performanceSales || []).filter(s => {
      const time = new Date(s.date || 0).getTime();
      return Number.isFinite(time) && (!from || time >= new Date(from + "T00:00:00").getTime()) && (!to || time <= new Date(to + "T23:59:59.999").getTime()) && !s.workerUid;
    }).length;
    host.innerHTML = `<div class="stats-grid manager-stats-grid"><div class="stat-card"><div class="stat-label">عدد الفواتير</div><div class="stat-value">${totalInvoices}</div></div><div class="stat-card"><div class="stat-label">القطع المباعة</div><div class="stat-value">${totalUnits}</div></div><div class="stat-card highlight"><div class="stat-label">إجمالي المبيعات</div><div class="stat-value">${UI.money(totalSales)}</div></div></div>${rows.length ? `<div class="table-wrap"><table class="manager-performance-table"><thead><tr><th>المحل / الفرع</th><th>العامل</th><th>الفواتير</th><th>القطع المباعة</th><th>إجمالي المبيعات</th></tr></thead><tbody>${rows.map(g => `<tr><td>${UI.esc(g.branch)}</td><td>${UI.esc(g.worker)}</td><td>${g.invoices}</td><td>${g.units}</td><td>${UI.money(g.total)}</td></tr>`).join("")}<tr class="manager-performance-total"><th colspan="2">الإجمالي</th><th>${totalInvoices}</th><th>${totalUnits}</th><th>${UI.money(totalSales)}</th></tr></tbody></table></div>` : `<p class="muted">لا توجد مبيعات مسجلة خلال هذه الفترة.</p>`}${missingWorkers ? `<p class="muted">ملاحظة: ${missingWorkers} فاتورة لا تحتوي على معرّف عامل، لذلك تظهر باسم «غير محدد» ولا تُنسب إلى أي عامل.</p>` : ""}`;
  },
  async exportPerformance(format) {
    if (Auth.role !== "manager") return;
    const rows = this.performanceRows();
    if (!rows.length) return UI.toast("لا توجد بيانات لتصديرها", "error");
    const from = document.getElementById("manager-performance-from")?.value || "كل الفترات";
    const to = document.getElementById("manager-performance-to")?.value || "حتى اليوم";
    const totalInvoices = rows.reduce((sum, x) => sum + x.invoices, 0);
    const totalUnits = rows.reduce((sum, x) => sum + x.units, 0);
    const totalSales = rows.reduce((sum, x) => sum + x.total, 0);
    const table = `<div style="margin-bottom:18px;color:#475467">الفترة: ${StockProExport.esc(from)} — ${StockProExport.esc(to)}</div><table style="width:100%;border-collapse:collapse"><thead><tr style="background:#edf2f7"><th style="padding:10px;border:1px solid #d8dee8">المحل / الفرع</th><th style="padding:10px;border:1px solid #d8dee8">العامل</th><th style="padding:10px;border:1px solid #d8dee8">الفواتير</th><th style="padding:10px;border:1px solid #d8dee8">القطع المباعة</th><th style="padding:10px;border:1px solid #d8dee8">إجمالي المبيعات</th></tr></thead><tbody>${rows.map(g => `<tr><td style="padding:9px;border:1px solid #d8dee8">${StockProExport.esc(g.branch)}</td><td style="padding:9px;border:1px solid #d8dee8">${StockProExport.esc(g.worker)}</td><td style="padding:9px;border:1px solid #d8dee8">${g.invoices}</td><td style="padding:9px;border:1px solid #d8dee8">${g.units}</td><td style="padding:9px;border:1px solid #d8dee8">${StockProExport.money(g.total)}</td></tr>`).join("")}<tr style="font-weight:bold;background:#f5f7fa"><td colspan="2" style="padding:10px;border:1px solid #d8dee8">الإجمالي</td><td style="padding:10px;border:1px solid #d8dee8">${totalInvoices}</td><td style="padding:10px;border:1px solid #d8dee8">${totalUnits}</td><td style="padding:10px;border:1px solid #d8dee8">${StockProExport.money(totalSales)}</td></tr></tbody></table>`;
    try {
      if (format === "print") await StockProExport.print("تقرير أداء الفروع والعمال", table);
      else await StockProExport.capture("تقرير أداء الفروع والعمال", table, format);
    } catch (error) { UI.toast(error.message || "تعذر إنشاء التقرير", "error"); }
  },

  async save(event) {
    event.preventDefault();
    const data = {
      name: document.getElementById("branch-name").value,
      code: document.getElementById("branch-code").value,
      type: document.getElementById("branch-type").value,
      location: document.getElementById("branch-location").value,
    };
    const id = document.getElementById("branch-id").value;
    const btn = document.getElementById("branch-save-btn");
    btn.disabled = true;
    try {
      if (id) await Database.updateBranch(id, data); else {
        const created = await Database.addBranch(data);
        if (!this.activeId) this.activeId = created.id;
      }
      UI.toast(t("saved"), "success");
      this.closeForm();
      await this.load();
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
    finally { btn.disabled = false; }
  },
  async openBranch(id) {
    const branch = this.items.find((b) => b.id === id && b.active !== false);
    if (!branch) return;
    await this.select(id);
    await App.showPage("products");
  },
  async importLegacy(id) {
    const branch = this.items.find((b) => b.id === id && b.active !== false);
    if (!branch) return;
    if (!confirm(t("confirmLegacyImport") + "\n\n" + branch.name)) return;
    try {
      UI.showLoading(true);
      const result = await Database.importLegacyDataToBranch(id);
      UI.toast(t("legacyImportSuccess") + " (" + result.copied + ")", "success");
      await this.load();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    } finally { UI.showLoading(false); }
  },
  fillBranchSelect(selectId) {
    const el = document.getElementById(selectId);
    const active = this.items.filter(b => b.active !== false);
    if (!el) return;
    el.innerHTML = active.map(b => `<option value="${UI.esc(b.id)}">${UI.esc(b.name)}</option>`).join("");
    el.value = this.activeId && active.some(b => b.id === this.activeId) ? this.activeId : (active[0]?.id || "");
  },
  addProductFromManager() {
    const first = this.items.find(b => b.active !== false);
    if (!first) return UI.toast(t("noBranches"), "error");
    if (!this.activeId || !this.items.some(b => b.id === this.activeId && b.active !== false)) this.activeId = first.id;
    this.syncSelector();
    Products.returnToManager = true;
    App.showPage("products").then(() => Products.openForm());
  },
  addExpenseFromManager() {
    if (!this.items.some(b => b.active !== false)) return UI.toast(t("noBranches"), "error");
    document.getElementById("manager-expense-form")?.reset();
    this.fillBranchSelect("manager-expense-branch");
    document.getElementById("manager-expense-modal")?.classList.add("open");
  },
  closeExpenseForm() {
    document.getElementById("manager-expense-modal")?.classList.remove("open");
  },
  async saveManagerExpense(e) {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const branchId = document.getElementById("manager-expense-branch").value;
      if (!branchId) throw new Error(t("selectBranchRequired"));
      const dateValue = document.getElementById("manager-expense-date").value;
      await Database.addExpense({
        name: document.getElementById("manager-expense-name").value,
        amount: document.getElementById("manager-expense-amount").value,
        category: document.getElementById("manager-expense-category").value,
        notes: document.getElementById("manager-expense-notes").value,
        date: dateValue ? new Date(dateValue).toISOString() : new Date().toISOString(),
      }, branchId);
      UI.toast(t("expenseRecorded"), "success");
      this.closeExpenseForm();
      await this.load();
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
    finally { btn.disabled = false; }
  },
  async exportOverview(format) {
    try {
      const active = this.items.filter(b => b.active !== false);
      const rows = [];
      const totals = { totalProducts: 0, totalStock: 0, totalSales: 0, totalPurchases: 0, totalExpenses: 0, grossProfit: 0, netProfit: 0 };
      for (const b of active) {
        const stats = await Database.getStatsForBranch(b.id);
        Object.keys(totals).forEach(key => totals[key] += Number(stats[key]) || 0);
        rows.push(`<tr><td>${UI.esc(b.name)}</td><td>${stats.totalProducts}</td><td>${stats.totalStock}</td><td>${StockProExport.money(stats.totalSales)}</td><td>${StockProExport.money(stats.totalPurchases)}</td><td>${StockProExport.money(stats.totalExpenses)}</td><td>${StockProExport.money(stats.grossProfit)}</td><td>${StockProExport.money(stats.netProfit)}</td></tr>`);
      }
      const totalRow = `<tr style="font-weight:bold;background:#eef2f7"><td>إجمالي جميع الفروع</td><td>${totals.totalProducts}</td><td>${totals.totalStock}</td><td>${StockProExport.money(totals.totalSales)}</td><td>${StockProExport.money(totals.totalPurchases)}</td><td>${StockProExport.money(totals.totalExpenses)}</td><td>${StockProExport.money(totals.grossProfit)}</td><td>${StockProExport.money(totals.netProfit)}</td></tr>`;
      const inner = `<div style="margin-bottom:14px;color:#475467">تقرير شامل لجميع الفروع النشطة · ${new Date().toLocaleDateString('ar-DZ')}</div><table><thead><tr><th>الفرع</th><th>المنتجات</th><th>القطع</th><th>المبيعات</th><th>المشتريات</th><th>المصاريف</th><th>الربح الإجمالي</th><th>صافي الربح</th></tr></thead><tbody>${rows.join("") || '<tr><td colspan="8">لا توجد فروع</td></tr>'}${active.length ? totalRow : ''}</tbody></table>`;
      await StockProExport.capture("تقرير أداء جميع الفروع", inner, format);
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
  },

  edit(id) {
    const b = this.items.find((x) => x.id === id);
    if (!b) return;
    document.getElementById("branch-id").value = b.id;
    document.getElementById("branch-name").value = b.name || "";
    document.getElementById("branch-code").value = b.code || "";
    document.getElementById("branch-type").value = b.type || "general";
    document.getElementById("branch-location").value = b.location || "";
    document.getElementById("branch-save-btn").textContent = t("saveChanges");
    document.getElementById("branch-modal-title").textContent = t("editBranch");
    document.getElementById("branch-modal")?.classList.add("open");
    document.getElementById("branch-name").focus();
  },
  resetForm() {
    document.getElementById("branch-form")?.reset();
    document.getElementById("branch-id").value = "";
    document.getElementById("branch-save-btn").textContent = t("addBranch");
    const title = document.getElementById("branch-modal-title");
    if (title) title.textContent = t("addBranch");
  },
  async toggle(id) {
    const b = this.items.find((x) => x.id === id);
    if (!b) return;
    try {
      await Database.setBranchActive(id, b.active === false);
      if (this.activeId === id && b.active !== false) this.activeId = null;
      UI.toast(t("saved"), "success");
      await this.load();
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
  },
};
