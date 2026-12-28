/* أرشيف فواتير كل الفروع للمدير */
const arNorm = (v) => String(v ?? "").toLowerCase().replace(/[\u064B-\u065F\u0640]/g, "")
  .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").trim();
const ManagerArchive = {
  items: [],
  val(id) { return document.getElementById(id)?.value || ""; },
  async load() {
    const host = document.getElementById("ma-results");
    if (!host || Auth.role !== "manager") return;
    host.innerHTML = '<p class="muted">جاري التحميل...</p>';
    try {
      this.items = await Database.getManagerSalesReports();
      Sales.history = this.items; // تستعملها أزرار الطباعة والتصدير
      const select = document.getElementById("ma-branch"), old = select.value;
      const names = new Map(this.items.map((s) => [s.branchId, s.branchName]));
      select.innerHTML = '<option value="">كل الفروع</option>' +
        [...names].map(([id, n]) => `<option value="${UI.esc(id)}">${UI.esc(n)}</option>`).join("");
      select.value = names.has(old) ? old : "";
      this.render();
    } catch (e) { host.innerHTML = `<p class="text-danger">${UI.esc(Auth.mapError(e))}</p>`; }
  },
  render() {
    const q = arNorm(this.val("ma-search")), branch = this.val("ma-branch");
    const from = this.val("ma-from"), to = this.val("ma-to");
    const list = this.items.filter((s) => {
      const d = s.date ? new Date(s.date) : null;
      return (!branch || s.branchId === branch) &&
        (!from || (d && d >= new Date(from + "T00:00:00"))) &&
        (!to || (d && d <= new Date(to + "T23:59:59.999"))) &&
        (!q || arNorm([s.invoiceNo, s.workerName, s.branchName, ...(s.items || []).map((i) => i.name)].join(" ")).includes(q));
    });
    const sum = list.reduce((t, s) => t + (Number(s.total) || 0), 0);
    document.getElementById("ma-count").textContent = `عدد الفواتير: ${list.length} · المجموع: ${UI.money(sum)}` +
      (list.length > 100 ? " · تظهر أحدث 100، استعمل البحث أو التاريخ" : "");
    const btn = (s, f, label) => `<button class="btn btn-sm btn-outline" onclick="StockProExport.invoice('${s.id}','${f}')">${label}</button>`;
    document.getElementById("ma-results").innerHTML = list.slice(0, 100).map((s) => `
      <details class="card">
        <summary><b>${UI.esc(s.invoiceNo || s.id)}</b> · ${UI.money(s.total)}<br>
          <small class="muted">${UI.formatDate(s.date)} · ${UI.esc(s.branchName)} · ${UI.esc(s.workerName || "")}</small></summary>
        ${(s.items || []).map((i) => `<p>${UI.esc(i.name)}: ${Number(i.quantity)} × ${UI.money(i.sellPrice)} = ${UI.money(i.lineTotal ?? i.quantity * i.sellPrice)}</p>`).join("")}
        ${btn(s, "pdf", "PDF")} ${btn(s, "png", "PNG")} ${btn(s, "print", "طباعة")}
        <button class="btn btn-sm btn-outline" onclick="StockProExport.shareInvoice('${s.id}')">مشاركة</button>
      </details>`).join("") || '<p class="muted">لا توجد فواتير مطابقة.</p>';
  },
};
