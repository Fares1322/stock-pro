/**
 * StockPro - Reports Module
 */
const Reports = {
  data: null,

  periodRange(period) {
    const now = new Date();
    const start = new Date(now);
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);

    if (period === "today") {
      start.setHours(0, 0, 0, 0);
    } else if (period === "week") {
      const day = start.getDay();
      const diff = day === 0 ? 6 : day - 1;
      start.setDate(start.getDate() - diff);
      start.setHours(0, 0, 0, 0);
    } else if (period === "month") {
      start.setDate(1);
      start.setHours(0, 0, 0, 0);
    } else if (period === "year") {
      start.setMonth(0, 1);
      start.setHours(0, 0, 0, 0);
    } else if (period === "custom") {
      const f = document.getElementById("report-from")?.value;
      const t = document.getElementById("report-to")?.value;
      return {
        from: f || null,
        to: t || null,
      };
    }
    return { from: start.toISOString(), to: end.toISOString() };
  },

  async generate() {
    const period = document.getElementById("report-period")?.value || "month";
    const customBox = document.getElementById("report-custom-dates");
    if (customBox) customBox.style.display = period === "custom" ? "flex" : "none";

    UI.showLoading(true);
    try {
      const range = this.periodRange(period);
      const [sales, purchases, expenses, products] = await Promise.all([
        Database.getSales(range.from, range.to),
        Database.getPurchases(range.from, range.to),
        Database.getExpenses(range.from, range.to),
        Database.getProducts(),
      ]);

      const totalSales = sales.reduce((s, x) => s + (x.total || 0), 0);
      const costOfGoods = sales.reduce((s, x) => s + (x.cost || 0), 0);
      const totalPurchases = purchases.reduce((s, x) => s + (x.total || 0), 0);
      const totalExpenses = expenses.reduce((s, x) => s + (x.amount || 0), 0);
      const grossProfit = totalSales - costOfGoods;
      const outstandingDebts = await Database.getOutstandingDebtTotal(
        Auth.role === "worker" ? Auth.branchId : (typeof Branches !== "undefined" ? Branches.activeId : null)
      );
      const netProfit = grossProfit - totalExpenses - outstandingDebts;

      // Top products
      const soldMap = {};
      sales.forEach((s) => {
        (s.items || []).forEach((i) => {
          if (!soldMap[i.productId]) soldMap[i.productId] = { name: i.name, qty: 0, revenue: 0 };
          soldMap[i.productId].qty += i.quantity;
          soldMap[i.productId].revenue += i.lineTotal || i.quantity * i.sellPrice;
        });
      });
      const topProducts = Object.values(soldMap)
        .sort((a, b) => b.qty - a.qty)
        .slice(0, 10);

      const lowStock = products.filter((p) => (p.quantity || 0) <= (p.minStock ?? 5));

      this.data = {
        range,
        totalSales,
        costOfGoods,
        totalPurchases,
        totalExpenses,
        grossProfit,
        netProfit,
        outstandingDebts,
        topProducts,
        lowStock,
        sales,
        purchases,
        expenses,
      };
      this.render();
    } catch (e) {
      UI.toast(Auth.mapError(e), "error");
    } finally {
      UI.showLoading(false);
    }
  },

  render() {
    const d = this.data;
    if (!d) return;
    const el = document.getElementById("report-results");
    if (!el) return;

    el.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-label">${t("totalSales")}</div><div class="stat-value">${UI.money(d.totalSales)}</div></div>
        <div class="stat-card"><div class="stat-label">${t("costOfGoods")}</div><div class="stat-value">${UI.money(d.costOfGoods)}</div></div>
        <div class="stat-card"><div class="stat-label">${t("grossProfit")}</div><div class="stat-value ${d.grossProfit >= 0 ? "text-success" : "text-danger"}">${UI.money(d.grossProfit)}</div></div>
        <div class="stat-card"><div class="stat-label">${t("expenses")}</div><div class="stat-value">${UI.money(d.totalExpenses)}</div></div>
        <div class="stat-card highlight"><div class="stat-label">${t("netProfit")}</div><div class="stat-value ${d.netProfit >= 0 ? "text-success" : "text-danger"}">${UI.money(d.netProfit)}</div><small class="muted">بعد خصم الديون المتبقية: ${UI.money(d.outstandingDebts)}</small></div>
        <div class="stat-card"><div class="stat-label">${t("purchases")}</div><div class="stat-value">${UI.money(d.totalPurchases)}</div></div>
      </div>

      <div class="report-section">
        <h3>${t("topProducts")}</h3>
        ${
          d.topProducts.length
            ? `<div class="table-wrap"><table>
                <thead><tr><th>#</th><th>${t("productName")}</th><th>${t("quantity")}</th><th>${t("total")}</th></tr></thead>
                <tbody>
                  ${d.topProducts
                    .map(
                      (p, i) =>
                        `<tr><td>${i + 1}</td><td>${UI.esc(p.name)}</td><td>${p.qty}</td><td>${UI.money(p.revenue)}</td></tr>`
                    )
                    .join("")}
                </tbody>
              </table></div>`
            : `<p class="muted">${t("noData")}</p>`
        }
      </div>

      <div class="report-section">
        <h3>${t("lowStockProducts")}</h3>
        ${
          d.lowStock.length
            ? `<div class="table-wrap"><table>
                <thead><tr><th>${t("productName")}</th><th>${t("quantity")}</th><th>${t("minStock")}</th></tr></thead>
                <tbody>
                  ${d.lowStock
                    .map(
                      (p) =>
                        `<tr><td>${UI.esc(p.name)}</td><td class="text-danger">${p.quantity || 0}</td><td>${p.minStock ?? 5}</td></tr>`
                    )
                    .join("")}
                </tbody>
              </table></div>`
            : `<p class="muted">${t("noData")}</p>`
        }
      </div>

      <div class="report-actions">
        <button class="btn btn-primary" onclick="StockProExport.report('png')">تصدير PNG</button>
        <button class="btn btn-secondary" onclick="StockProExport.report('pdf')">تصدير PDF</button>
        <button class="btn btn-outline" onclick="StockProExport.report('print')">طباعة التقرير</button>
      </div>
    `;
  },

  // Export actions are handled by the shared Arabic export module.
};
