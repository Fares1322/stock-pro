/**
 * StockPro - Main Application
 */
const UI = {
  _loadDepth: 0,
  _debounceTimers: Object.create(null),

  esc(str) {
    const d = document.createElement("div");
    d.textContent = str == null ? "" : String(str);
    return d.innerHTML;
  },

  money(n) {
    const v = Number(n) || 0;
    return (
      v.toLocaleString(currentLang === "ar" ? "ar-DZ" : currentLang === "fr" ? "fr-FR" : "en-US", {
        maximumFractionDigits: 2,
      }) +
      " " +
      t("currency")
    );
  },

  formatDate(iso) {
    if (!iso) return "-";
    try {
      return new Date(iso).toLocaleString(currentLang === "ar" ? "ar-DZ" : undefined, {
        dateStyle: "short",
        timeStyle: "short",
      });
    } catch {
      return String(iso);
    }
  },

  toast(msg, type) {
    const box = document.getElementById("toast-container");
    if (!box) return;
    const el = document.createElement("div");
    el.className = "toast toast-" + (type || "info");
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.classList.add("show"), 10);
    setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => el.remove(), 300);
    }, 3200);
  },

  showLoading(show) {
    if (show) this._loadDepth += 1;
    else this._loadDepth = Math.max(0, this._loadDepth - 1);
    const el = document.getElementById("global-loader");
    if (el) {
      el.classList.toggle("show", this._loadDepth > 0);
      const label = el.querySelector(".loader-label");
      if (label) label.textContent = t("loading") || "جارٍ التحميل...";
    }
  },

  emptyState(message, icon) {
    return `<div class="empty-state"><div class="empty-icon">${icon || "📭"}</div><p>${this.esc(message || t("noData"))}</p></div>`;
  },

  debounce(key, fn, wait) {
    if (this._debounceTimers[key]) clearTimeout(this._debounceTimers[key]);
    this._debounceTimers[key] = setTimeout(() => {
      delete this._debounceTimers[key];
      fn();
    }, wait || 220);
  },
};

const Dashboard = {
  async refresh() {
    const page = document.getElementById("dashboard-page");
    if (!page || !page.classList.contains("active")) return;
    UI.showLoading(true);
    try {
      const stats = Auth.role === "manager"
        ? await Database.getManagerDashboardStats()
        : await Database.getStats();
      if (Auth.role === "manager") await this.refreshDaily();
      if (typeof StockAlerts !== "undefined") await StockAlerts.syncPushTag(stats.products);
      const set = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
      };
      set("stat-products", stats.totalProducts);
      set("stat-stock", stats.totalStock);
      set("stat-stock-cost", UI.money(stats.stockCost));
      set("stat-stock-value", UI.money(stats.stockValue));
      set("stat-sales", UI.money(stats.totalSales));
      set("stat-profit", UI.money(stats.netProfit));
      set("stat-low", stats.lowStockCount);
      const alertBadge = document.getElementById("nav-alert-count");
      if (alertBadge) { const count = stats.products.filter(p => Number(p.quantity || 0) <= Number(p.minStock ?? 5)).length; alertBadge.textContent = count; alertBadge.classList.toggle("is-zero", count === 0); }

      const profitEl = document.getElementById("stat-profit");
      if (profitEl) {
        profitEl.classList.toggle("text-success", stats.netProfit >= 0);
        profitEl.classList.toggle("text-danger", stats.netProfit < 0);
      }

      // low stock list
      const lowEl = document.getElementById("dashboard-low-stock");
      if (lowEl) {
        const low = stats.products.filter((p) => (p.quantity || 0) <= (p.minStock ?? 5));
        if (!low.length) {
          lowEl.innerHTML = UI.emptyState(t("noData"), "✅");
        } else {
          lowEl.innerHTML = low
            .slice(0, 8)
            .map(
              (p) =>
                `<div class="list-item"><span>${UI.esc(p.name)}</span><span class="text-danger">${p.quantity || 0}</span></div>`
            )
            .join("");
        }
      }

      // recent sales
      const recentEl = document.getElementById("dashboard-recent-sales");
      if (recentEl) {
        const recent = stats.sales.slice(0, 5);
        if (!recent.length) {
          recentEl.innerHTML = UI.emptyState(t("noData"), "🧾");
        } else {
          recentEl.innerHTML = recent
            .map(
              (s) =>
                `<div class="list-item"><span>${UI.formatDate(s.date)}</span><span>${UI.money(s.total)}</span></div>`
            )
            .join("");
        }
      }
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      UI.showLoading(false);
    }
  },

  async refreshDaily() {
    const host = document.getElementById("daily-overview-stats");
    if (!host || Auth.role !== "manager") return;
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    set("daily-sales", "جارٍ التحميل...");
    try {
      const report = await Database.getManagerDailyOverview();
      set("daily-overview-date", "ملخص يوم " + report.dateLabel + " · جميع الفروع");
      set("daily-sales", UI.money(report.sales));
      set("daily-invoices", report.invoices.toLocaleString("ar-DZ"));
      set("daily-units", report.units.toLocaleString("ar-DZ"));
      set("daily-expenses", UI.money(report.expenses));
      set("daily-gross", UI.money(report.gross));
      set("daily-net", report.net === null ? "غير مكتمل" : UI.money(report.net));
      const note = document.getElementById("daily-overview-note");
      if (note) note.textContent = report.missingCostInvoices
        ? "تنبيه: تكلفة البضاعة غير متوفرة لـ " + report.missingCostInvoices + " فاتورة؛ لذلك صافي الربح غير مكتمل."
        : "صافي الربح = المبيعات − تكلفة البضاعة المباعة − مصاريف اليوم. لا يشمل الديون غير المسجلة.";
      const breakdown = document.getElementById("daily-branch-breakdown");
      if (breakdown) breakdown.innerHTML = report.branches.length
        ? '<div class="table-wrap"><table><thead><tr><th>الفرع</th><th>الفواتير</th><th>القطع</th><th>المبيعات</th><th>المصاريف</th></tr></thead><tbody>' +
          report.branches.map(b => '<tr><td>' + UI.esc(b.name) + '</td><td>' + b.invoices + '</td><td>' + b.units + '</td><td>' + UI.money(b.sales) + '</td><td>' + UI.money(b.expenses) + '</td></tr>').join("") +
          '</tbody></table></div>'
        : UI.emptyState("لا توجد فروع نشطة.", "🏬");
    } catch (error) {
      set("daily-sales", "تعذّر التحميل");
      UI.toast(Auth.mapError(error), "error");
    }
  },
};

const App = {
  async init() {
    // theme
    const theme = localStorage.getItem("stockpro_theme") || "light";
    document.documentElement.setAttribute("data-theme", theme);

    // language
    setLanguage(currentLang);

    // Wait for Firebase's initial persisted-auth state before opening protected data.
    // Auth.init() resolves after onAuthStateChanged has delivered its first result.
    await Auth.init();
    if (!Auth.currentUser) {
      // A signed-out visitor should return to login quietly; do not throw an
      // unhandled "Not authenticated" rejection during normal page startup.
      if (!window.location.pathname.endsWith('/login.html')) {
        window.location.replace('login.html');
      }
      return;
    }
    // Load the owner's branches before any inventory or sales page accesses data.
    await Branches.load();
    if (Auth.role === "worker") {
      document.querySelectorAll("button[data-page]").forEach(btn => {
        const page = btn.getAttribute("data-page");
        const allowed = ({ products: Auth.permissions.viewProducts || Auth.permissions.createProducts || Auth.permissions.editProducts || Auth.permissions.deleteProducts || Auth.permissions.adjustStock || Auth.permissions.manageProducts, expiry: Auth.permissions.viewProducts || Auth.permissions.createProducts || Auth.permissions.editProducts || Auth.permissions.createSales || Auth.permissions.managePurchases || Auth.permissions.viewReports, sales: Auth.permissions.viewSales || Auth.permissions.createSales || Auth.permissions.manageSales, purchases: Auth.permissions.viewPurchases || Auth.permissions.managePurchases, expenses: Auth.permissions.viewExpenses || Auth.permissions.manageExpenses, reports: Auth.permissions.viewReports || Auth.permissions.viewFinancialReports, branches: false, settings: true, "manager-sales-reports": false, dashboard: false, alerts: Auth.permissions.viewProducts || Auth.permissions.manageProducts, archive: Auth.permissions.viewInvoices || Auth.permissions.viewSales || Auth.permissions.manageSales, debts: true })[page] === true;
        btn.style.display = allowed ? "" : "none";
      });
      document.querySelectorAll(".manager-return-btn,.branch-switch-wrap").forEach(el => el.style.display = "none");
      document.getElementById("employees-panel")?.remove();
      document.querySelectorAll(".manager-quick-actions").forEach(el => el.style.display = "none");
    } else {
      // The manager's home is the branch-control centre. Operational pages are
      // reached only after opening a branch, never from the manager sidebar.
      document.querySelectorAll("button[data-page]").forEach(btn => {
        const page = btn.getAttribute("data-page");
        btn.style.display = ["dashboard", "branches", "branch-create", "settings", "manager-sales-reports", "manager-archive", "finance", "expiry"].includes(page) ? "" : "none";
      });
      document.querySelectorAll(".manager-return-btn").forEach(el => el.style.display = "");
    }

    const nameEl = document.getElementById("user-store-name");
    if (nameEl) nameEl.textContent = (Auth.profile && Auth.profile.storeName) || Auth.currentUser.email;

    this.bindNav();
    this.showPage(Auth.role === "worker" ? ((Auth.permissions.viewProducts || Auth.permissions.createProducts || Auth.permissions.editProducts || Auth.permissions.deleteProducts || Auth.permissions.adjustStock || Auth.permissions.manageProducts) ? "products" : ((Auth.permissions.viewSales || Auth.permissions.createSales || Auth.permissions.manageSales) ? "sales" : (Auth.permissions.viewPurchases || Auth.permissions.managePurchases) ? "purchases" : (Auth.permissions.viewExpenses || Auth.permissions.manageExpenses) ? "expenses" : (Auth.permissions.viewReports || Auth.permissions.viewFinancialReports) ? "reports" : (Auth.permissions.viewInvoices ? "archive" : "products"))) : "dashboard");
    applyTranslations();

    // online/offline
    window.addEventListener("online", () => UI.toast("Online", "success"));
    window.addEventListener("offline", () => UI.toast(t("offline"), "error"));
  },

  bindNav() {
    document.querySelectorAll("button[data-page]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const page = btn.getAttribute("data-page");
        this.showPage(page);
        document.getElementById("sidebar")?.classList.remove("open");
        document.getElementById("sidebar-overlay")?.classList.remove("open");
      });
    });

    document.getElementById("btn-menu")?.addEventListener("click", () => {
      document.getElementById("sidebar")?.classList.toggle("open");
      document.getElementById("sidebar-overlay")?.classList.toggle("open");
    });
    document.getElementById("sidebar-overlay")?.addEventListener("click", () => {
      document.getElementById("sidebar")?.classList.remove("open");
      document.getElementById("sidebar-overlay")?.classList.remove("open");
    });

    document.getElementById("btn-logout")?.addEventListener("click", () => Auth.logout());
  },

  async showPage(name) {
    if (Auth.role === "worker") {
      const allowed = ({ products: Auth.permissions.viewProducts || Auth.permissions.createProducts || Auth.permissions.editProducts || Auth.permissions.deleteProducts || Auth.permissions.adjustStock || Auth.permissions.manageProducts, expiry: Auth.permissions.viewProducts || Auth.permissions.createProducts || Auth.permissions.editProducts || Auth.permissions.createSales || Auth.permissions.managePurchases || Auth.permissions.viewReports, sales: Auth.permissions.viewSales || Auth.permissions.createSales || Auth.permissions.manageSales, purchases: Auth.permissions.viewPurchases || Auth.permissions.managePurchases, expenses: Auth.permissions.viewExpenses || Auth.permissions.manageExpenses, reports: Auth.permissions.viewReports || Auth.permissions.viewFinancialReports, branches: false, settings: true, "manager-sales-reports": false, dashboard: false, alerts: Auth.permissions.viewProducts || Auth.permissions.manageProducts, archive: Auth.permissions.viewInvoices || Auth.permissions.viewSales || Auth.permissions.manageSales, debts: true })[name];
      if (!allowed) { UI.toast("ليس لديك صلاحية لفتح هذه الصفحة", "error"); return; }
    } else {
      const managerPages = ["dashboard", "branches", "branch-create", "settings", "manager-sales-reports", "manager-archive", "finance", "expiry"];
      const branchPages = ["products", "alerts", "sales", "archive", "purchases", "expenses", "reports"];
      if (!managerPages.includes(name) && !branchPages.includes(name)) return;
      if (branchPages.includes(name) && !Branches.activeId) {
        UI.toast("اختر فرعاً أولاً من لوحة إدارة الفروع", "error");
        await App.showPage("branches");
        return;
      }
    }
    document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
    document.querySelectorAll("button[data-page]").forEach((b) => b.classList.remove("active"));
    document.getElementById(name + "-page")?.classList.add("active");
    document.querySelectorAll(`[data-page="${name}"]`).forEach((b) => b.classList.add("active"));

    const titles = {
      dashboard: "dashboard",
      products: "products",
      expiry: "المنتجات منتهية الصلاحية",
      alerts: "stockAlerts",
      sales: "sales",
      archive: "invoiceArchive",
      purchases: "purchases",
      expenses: "expenses",
      reports: "reports",
      branches: "branches",
      settings: "settings",
      "manager-sales-reports": "reports",
      "manager-archive": "invoiceArchive",
      finance: "الصندوق والديون",
      debts: "الديون والسداد",
    };
    const titleEl = document.getElementById("page-title");
    if (titleEl) titleEl.textContent = t(titles[name] || name);

    if (name === "dashboard") await Dashboard.refresh();
    if (name === "products") await Products.load();
    if (name === "expiry") await ExpiryProducts.load();
    if (name === "alerts") await StockAlerts.render(true);
    if (name === "sales") await Sales.load();
    if (name === "archive") {
      UI.showLoading(true);
      try { Sales.history = await Database.getSales(); Sales.renderArchive(); }
      catch (e) { UI.toast(Auth.mapError(e), "error"); }
      finally { UI.showLoading(false); }
    }
    if (name === "purchases") await Purchases.load();
    if (name === "expenses") await Expenses.load();
    if (name === "reports") await Reports.generate();
    if (name === "branches") await Branches.load();
    if (name === "branch-create") await Branches.loadCreatePage();
    if (name === "manager-sales-reports") await ManagerSalesReports.load();
    if (name === "manager-archive") await ManagerArchive.load();
    if (name === "finance") await Finance.load();
    if (name === "debts" && Auth.role === "worker") await Finance.loadWorker();
    if (name === "settings") this.loadSettings();
    applyTranslations();
  },

  loadSettings() {
    const lang = document.getElementById("setting-lang");
    const theme = document.getElementById("setting-theme");
    const store = document.getElementById("setting-store-name");
    const storeGroup = document.getElementById("setting-store-name-wrap");
    const workerInfo = document.getElementById("worker-account-settings");
    const managerOnly = document.getElementById("manager-only-settings");
    const isWorker = Auth.role === "worker";
    if (lang) lang.value = currentLang;
    if (theme) theme.value = document.documentElement.getAttribute("data-theme") || "light";
    if (store) store.value = (Auth.profile && Auth.profile.storeName) || "";
    if (storeGroup) storeGroup.style.display = isWorker ? "none" : "";
    if (store) store.required = !isWorker;
    if (workerInfo) {
      workerInfo.style.display = isWorker ? "" : "none";
      const name = document.getElementById("worker-settings-name");
      const email = document.getElementById("worker-settings-email");
      const branch = document.getElementById("worker-settings-branch");
      if (name) name.textContent = (Auth.profile && Auth.profile.employeeName) || Auth.currentUser?.email || "—";
      if (email) email.textContent = Auth.currentUser?.email || "—";
      if (branch) branch.textContent = Auth.branchId || "—";
    }
    if (managerOnly) managerOnly.style.display = isWorker ? "none" : "";
    if (typeof TelegramLink !== "undefined") TelegramLink.load();
  },

  async saveSettings(e) {
    e.preventDefault();
    const lang = document.getElementById("setting-lang").value;
    const theme = document.getElementById("setting-theme").value;
    const storeName = document.getElementById("setting-store-name").value.trim();

    setLanguage(lang);
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("stockpro_theme", theme);

    try {
      if (Auth.role === "manager") {
        await Auth.updateProfile({ storeName, settings: { language: lang, theme } });
        const nameEl = document.getElementById("user-store-name");
        if (nameEl) nameEl.textContent = storeName || Auth.currentUser.email;
      } else {
        // Worker preferences are local; never write to the owner profile.
        localStorage.setItem("stockpro_language", lang);
      }
      UI.toast(t("saved"), "success");
      applyTranslations();
    } catch (err) {
      UI.toast(Auth.mapError(err), "error");
    }
  },
};

// Login page bootstrap
const LoginPage = {
  mode: "login",

  init() {
    setLanguage(currentLang);
    applyTranslations();
    const theme = localStorage.getItem("stockpro_theme") || "light";
    document.documentElement.setAttribute("data-theme", theme);

    auth.onAuthStateChanged((user) => {
      if (user) window.location.href = "index.html";
    });

    document.getElementById("auth-form")?.addEventListener("submit", (e) => this.submit(e));
    document.getElementById("password-reset-link")?.addEventListener("click", (e) => this.resetPassword(e));
    document.getElementById("auth-role")?.addEventListener("change", () => {
      // Only managers may enter registration mode. Switching to worker always returns to login.
      if (this.selectedRole() !== "manager") this.mode = "login";
      this.updateMode();
    });
    document.getElementById("toggle-auth-mode")?.addEventListener("click", (e) => {
      e.preventDefault();
      if (this.selectedRole() !== "manager") return;
      this.mode = this.mode === "login" ? "register" : "login";
      this.updateMode();
    });
    this.updateMode();
  },

  selectedRole() {
    return document.getElementById("auth-role")?.value || "manager";
  },

  updateMode() {
    const role = this.selectedRole();
    if (role === "worker") this.mode = "login";
    const isReg = this.mode === "register" && role === "manager";
    const toggleWrap = document.getElementById("auth-toggle-wrap");
    const toggle = document.getElementById("toggle-auth-mode");
    document.getElementById("auth-title").textContent = isReg ? t("register") : t("login");
    document.getElementById("auth-submit").textContent = isReg ? t("register") : t("login");
    document.getElementById("register-fields").style.display = isReg ? "block" : "none";
    document.getElementById("register-fields-2").style.display = isReg ? "block" : "none";
    toggleWrap.style.display = role === "manager" ? "block" : "none";
    const resetWrap = document.getElementById("password-reset-wrap");
    if (resetWrap) resetWrap.style.display = !isReg ? "block" : "none";
    toggle.textContent = isReg ? t("hasAccount") : "إنشاء حساب مدير جديد";
    document.getElementById("auth-store").required = isReg;
    document.getElementById("auth-confirm").required = isReg;
    const privacyWrap = document.getElementById("privacy-consent-wrap");
    const privacyConsent = document.getElementById("privacy-consent");
    if (privacyWrap) privacyWrap.style.display = isReg ? "block" : "none";
    if (privacyConsent) privacyConsent.required = isReg;
    document.getElementById("auth-password").setAttribute("autocomplete", isReg ? "new-password" : "current-password");
  },

  async resetPassword(e) {
    e.preventDefault();
    const emailInput = document.getElementById("auth-email");
    const errEl = document.getElementById("auth-error");
    const email = String(emailInput?.value || "").trim();
    errEl.textContent = "";
    if (!email) {
      errEl.textContent = "أدخل بريدك الإلكتروني في خانة البريد أولاً.";
      emailInput?.focus();
      return;
    }
    const link = document.getElementById("password-reset-link");
    if (link) link.style.pointerEvents = "none";
    try {
      await Auth.sendWorkerPasswordReset(email);
      errEl.style.color = "#16803c";
      errEl.textContent = "إذا كان البريد مسجلاً، فستصلك رسالة لإعادة تعيين كلمة المرور. تحقق أيضاً من البريد غير المرغوب فيه.";
    } catch (err) {
      errEl.style.color = "";
      errEl.textContent = Auth.mapError(err);
    } finally {
      if (link) link.style.pointerEvents = "";
    }
  },

  async submit(e) {
    e.preventDefault();
    const email = document.getElementById("auth-email").value.trim();
    const password = document.getElementById("auth-password").value;
    const btn = document.getElementById("auth-submit");
    const errEl = document.getElementById("auth-error");
    errEl.textContent = "";
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      if (this.mode === "register") {
        if (!document.getElementById("privacy-consent")?.checked) {
          throw new Error("يجب الموافقة على سياسة الخصوصية قبل إنشاء الحساب.");
        }
        const storeName = document.getElementById("auth-store").value.trim();
        const confirm = document.getElementById("auth-confirm").value;
        if (password !== confirm) throw new Error(t("passwordMismatch"));
        if (password.length < 6) throw new Error(t("weakPassword"));
        await Auth.register(email, password, storeName);
        UI.toast(t("registerSuccess"), "success");
      } else {
        await Auth.login(email, password, this.selectedRole());
        UI.toast(t("loginSuccess"), "success");
      }
      window.location.href = "index.html";
    } catch (err) {
      errEl.textContent = Auth.mapError(err);
    } finally {
      btn.disabled = false;
    }
  },
};

// Boot
document.addEventListener("DOMContentLoaded", () => {
  if (document.body.dataset.page === "login") {
    LoginPage.init();
  } else if (document.body.dataset.page === "app") {
    App.init();
  }
});
