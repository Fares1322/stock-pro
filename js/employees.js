/* StockPro advanced employee permissions - manager-only controls */
const Employees = {
  selectedBranchFilter: null,
  editingUid: null,
  permissionGroups: [
    { title: "المنتجات والمخزون", items: [
      ["viewProducts","مشاهدة المنتجات"],["createProducts","إضافة منتج"],["editProducts","تعديل المنتجات"],["deleteProducts","حذف المنتجات"],["adjustStock","تعديل الكميات"]
    ]},
    { title: "المبيعات", items: [
      ["viewSales","مشاهدة المبيعات"],["createSales","تسجيل البيع"],["manageSales","تعديل وحذف المبيعات"],["viewInvoices","عرض الفواتير"]
    ]},
    { title: "المشتريات والمصاريف", items: [
      ["viewPurchases","مشاهدة المشتريات"],["managePurchases","إدارة المشتريات"],["inputPurchaseCost","إدخال تكلفة الشراء"],["viewExpenses","مشاهدة المصاريف"],["manageExpenses","إدارة المصاريف"]
    ]},
    { title: "التقارير والبيانات المالية", items: [
      ["viewReports","عرض تقارير الفرع"],["viewPurchasePrice","عرض سعر الشراء"],["setPurchasePrice","إدخال سعر الشراء عند إضافة منتج"],["editPurchasePrice","تعديل سعر الشراء"],["viewInventoryCost","عرض تكلفة المخزون"],["viewFinancialReports","عرض التقارير المالية والأرباح"]
    ]}
  ],
  getPermissionKeys() { return this.permissionGroups.flatMap(g => g.items.map(x => x[0])); },
  collectPermissions() {
    const out = {};
    this.getPermissionKeys().forEach(key => {
      const el = document.getElementById("emp-" + key);
      out[key] = !!(el && el.checked);
    });
    return out;
  },
  renderPermissionControls(targetId, prefix="emp-") {
    const host = document.getElementById(targetId);
    if (!host) return;
    host.innerHTML = this.permissionGroups.map(group => `
      <section class="permission-group">
        <h4>${UI.esc(group.title)}</h4>
        <div class="permission-grid">${group.items.map(([key,label]) => `
          <label class="permission-option"><input type="checkbox" id="${prefix}${key}"> <span>${UI.esc(label)}</span></label>
        `).join("")}</div>
      </section>`).join("");
  },
  async load() {
    const host = document.getElementById('employees-list');
    if (!host || Auth.role !== 'manager') return;
    try {
      const [rows, sales, logs] = await Promise.all([Auth.getEmployees(), Database.getManagerSalesReports(), Database.getManagerActivityReports()]);
      const q = (document.getElementById("employee-search")?.value || "").trim().toLowerCase();
      let visible = this.selectedBranchFilter ? rows.filter(x => x.branchId === this.selectedBranchFilter) : rows;
      if (q) {
        visible = visible.filter(x =>
          String(x.name || "").toLowerCase().includes(q) ||
          String(x.email || "").toLowerCase().includes(q) ||
          String(x.branchName || "").toLowerCase().includes(q)
        );
      }
      const branchName = this.selectedBranchFilter ? ((Branches.items.find(b=>b.id===this.selectedBranchFilter)||{}).name || "") : "";
      const filterHead = this.selectedBranchFilter
        ? `<div class="employee-filter-note">عمال فرع: <b>${UI.esc(branchName)}</b> <button class="btn btn-outline btn-sm" type="button" onclick="Employees.clearBranchFilter()">عرض جميع العمال</button></div>` : "";
      if (!visible.length) { host.innerHTML = filterHead + '<p class="muted">لا يوجد عمال في هذا الفرع حالياً.</p>'; return; }
      host.innerHTML = filterHead + visible.map(x => {
        const workerSales = sales.filter(s => s.workerUid === x.id);
        const workerLogs = logs.filter(a => a.workerUid === x.id);
        const total = workerSales.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0);
        const units = workerSales.reduce((sum, sale) => sum + (sale.items || []).reduce((n, item) => n + (Number(item.quantity) || 0), 0), 0);
        const last = workerLogs[0]?.date || (x.lastActiveAt?.toDate ? x.lastActiveAt.toDate().toISOString() : null);
        return `
        <div class="list-item employee-row">
          <span class="employee-summary"><b>${UI.esc(x.name || x.id)}</b>
            <small class="muted"> · ${UI.esc(x.email || 'بريد غير محفوظ')}</small>
            <small class="muted"> · الفرع: ${UI.esc((Branches.items.find(b=>b.id===x.branchId)||{}).name || x.branchId)}</small>
            <small class="muted"> · ${x.active ? 'نشط' : 'موقوف'}</small>
            <small class="muted"> · الفواتير: ${workerSales.length} · القطع: ${units} · المبيعات: ${UI.money(total)}</small>
            <small class="muted"> · آخر نشاط مسجل: ${last ? new Date(last).toLocaleString('ar-DZ') : 'لا يوجد نشاط مسجل'}</small>
          </span>
          <span class="employee-actions">
            <button class="btn btn-primary btn-sm" type="button" onclick="Employees.showActivity('${x.id}')">سجل النشاط</button>
            <button class="btn btn-outline btn-sm" type="button" onclick="Employees.openEdit('${x.id}')">تعديل العامل</button>
            <button class="btn btn-primary btn-sm" type="button" onclick="Employees.openPermissions('${x.id}')">إدارة الصلاحيات</button>
            <button class="btn btn-outline btn-sm" type="button" onclick="Employees.resetPassword('${x.id}')" ${x.email ? '' : 'disabled'}>إعادة تعيين كلمة المرور</button>
            <button class="btn btn-outline btn-sm" type="button" onclick="Employees.toggle('${x.id}',${!x.active})">${x.active ? 'إيقاف' : 'تفعيل'}</button>
          </span>
        </div>`;
      }).join('');
    } catch (e) { host.innerHTML = `<p class="text-danger">${UI.esc(Auth.mapError(e))}</p>`; }
  },
  clearBranchFilter() { this.selectedBranchFilter = null; this.load(); },
  openForBranch(branchId) {
    if (Auth.role !== "manager") return;
    this.selectedBranchFilter = branchId;
    this.load();
    const panel = document.getElementById("employees-panel");
    panel?.scrollIntoView({behavior:"smooth",block:"start"});
  },
  openCreate(branchId = null) {
    if (Auth.role !== 'manager') return;
    this.editingUid = null;
    const select = document.getElementById('employee-branch');
    select.innerHTML = Branches.items.filter(b=>b.active!==false).map(b=>`<option value="${UI.esc(b.id)}">${UI.esc(b.name)}</option>`).join('');
    if (!select.options.length) return UI.toast('أضف فرعاً أولاً', 'error');
    if (branchId && [...select.options].some(o => o.value === branchId)) select.value = branchId;
    document.getElementById('employee-form').reset();
    this.renderPermissionControls("employee-permissions");
    // Safe defaults: basic product/sales workflow only; all financial permissions stay off.
    ["viewProducts","viewSales","createSales"].forEach(k => { const el=document.getElementById("emp-"+k); if(el) el.checked=true; });
    document.getElementById('employee-password').required = true;
    document.getElementById('employee-password-wrap').style.display = '';
    document.getElementById('employee-email').disabled = false;
    document.getElementById('employee-submit-btn').textContent = 'إنشاء حساب العامل';
    document.getElementById('employee-modal-title').textContent = "إضافة عامل";
    document.getElementById('employee-modal').classList.add('open');
  },
  async openEdit(uid) {
    if (Auth.role !== 'manager') return;
    try {
      const worker = (await Auth.getEmployees()).find(x => x.id === uid);
      if (!worker) return UI.toast('العامل غير موجود', 'error');
      this.editingUid = uid;
      const select = document.getElementById('employee-branch');
      select.innerHTML = Branches.items.filter(b=>b.active!==false || b.id===worker.branchId).map(b=>`<option value="${UI.esc(b.id)}">${UI.esc(b.name)}</option>`).join('');
      document.getElementById('employee-name').value = worker.name || '';
      document.getElementById('employee-email').value = worker.email || '';
      document.getElementById('employee-email').disabled = true;
      document.getElementById('employee-branch').value = worker.branchId || '';
      document.getElementById('employee-password').value = '';
      document.getElementById('employee-password').required = false;
      document.getElementById('employee-password-wrap').style.display = 'none';
      this.renderPermissionControls('employee-permissions');
      this.getPermissionKeys().forEach(k => { const el=document.getElementById('emp-'+k); if(el) el.checked = worker.permissions?.[k] === true; });
      document.getElementById('employee-modal-title').textContent = 'تعديل بيانات العامل';
      document.getElementById('employee-submit-btn').textContent = 'حفظ التعديلات';
      document.getElementById('employee-modal').classList.add('open');
    } catch (e) { UI.toast(Auth.mapError(e), 'error'); }
  },
  close() { document.getElementById('employee-modal')?.classList.remove('open'); this.editingUid = null; document.getElementById('employee-email').disabled = false; },
  async save(e) {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]'); if (btn.disabled) return; btn.disabled = true;
    try {
      const data = {
        name: document.getElementById('employee-name').value.trim(),
        branchId: document.getElementById('employee-branch').value,
        permissions: this.collectPermissions()
      };
      if (this.editingUid) {
        await Auth.updateEmployee(this.editingUid, data);
        UI.toast('تم حفظ تعديلات العامل', 'success');
      } else {
        await Auth.createEmployee({ ...data, email: document.getElementById('employee-email').value.trim(), password: document.getElementById('employee-password').value });
        UI.toast('تم إنشاء حساب العامل وربطه بالفرع', 'success');
      }
      this.close(); await Branches.render();
    } catch (err) { UI.toast(Auth.mapError(err), 'error'); }
    finally { btn.disabled = false; }
  },
  async openPermissions(uid) {
    if (Auth.role !== "manager") return;
    try {
      const rows = await Auth.getEmployees();
      const worker = rows.find(x => x.id === uid);
      if (!worker) throw new Error("العامل غير موجود");
      this.editingUid = uid;
      this.renderPermissionControls("permission-editor-controls", "editperm-");
      const current = worker.permissions || {};
      if (current.manageProducts === true) {
        ["createProducts","editProducts","deleteProducts","adjustStock"].forEach(key => { current[key] = true; });
      }
      this.getPermissionKeys().forEach(key => {
        const el = document.getElementById("editperm-" + key);
        if (el) el.checked = current[key] === true;
      });
      document.getElementById("permission-editor-name").textContent = worker.name || worker.email || "العامل";
      document.getElementById("permission-editor-modal").classList.add("open");
    } catch (e) { UI.toast(Auth.mapError(e), "error"); }
  },
  closePermissions() { document.getElementById("permission-editor-modal")?.classList.remove("open"); this.editingUid = null; },
  async savePermissions() {
    if (Auth.role !== "manager" || !this.editingUid) return;
    const btn = document.getElementById("permission-save-btn");
    btn.disabled = true;
    try {
      const permissions = {};
      this.getPermissionKeys().forEach(key => {
        permissions[key] = document.getElementById("editperm-" + key)?.checked === true;
      });
      await Auth.updateEmployee(this.editingUid, { permissions });
      UI.toast("تم حفظ صلاحيات العامل", "success");
      this.closePermissions();
      await this.load();
    } catch (e) { UI.toast(Auth.mapError(e), "error"); }
    finally { btn.disabled = false; }
  },
  async toggle(uid, active) {
    try { await Auth.updateEmployee(uid, { active }); UI.toast(active ? 'تم تفعيل العامل' : 'تم إيقاف العامل', 'success'); await this.load(); }
    catch (e) { UI.toast(Auth.mapError(e), 'error'); }
  },
  async showActivity(uid) {
    if (Auth.role !== "manager") return;
    try {
      const [workers, logs] = await Promise.all([Auth.getEmployees(), Database.getManagerActivityReports()]);
      const worker = workers.find(w => w.id === uid);
      if (!worker) throw new Error("العامل غير موجود");
      const rows = logs.filter(row => row.workerUid === uid).slice(0, 100);
      const host = document.getElementById("employee-activity-content");
      if (!host) return;
      host.innerHTML = `<p class="muted">${UI.esc(worker.name || worker.email || uid)} · آخر 100 عملية مسجلة</p>` + (rows.length ? `<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>الفرع</th><th>العملية</th><th>التفاصيل</th></tr></thead><tbody>${rows.map(row => `<tr><td>${UI.esc(row.date ? new Date(row.date).toLocaleString('ar-DZ') : '—')}</td><td>${UI.esc(row.branchName || '—')}</td><td>${UI.esc(row.action || '—')}</td><td>${UI.esc(row.details || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">لا توجد عمليات مسجلة لهذا العامل حتى الآن.</p>');
      document.getElementById("employee-activity-modal")?.classList.add("open");
    } catch (e) { UI.toast(Auth.mapError(e), "error"); }
  },
  closeActivity() { document.getElementById("employee-activity-modal")?.classList.remove("open"); },

  async resetPassword(uid) {
    if (!confirm('سيتم إرسال رابط إعادة تعيين كلمة المرور إلى بريد العامل. متابعة؟')) return;
    try { const email = await Auth.sendEmployeePasswordReset(uid); UI.toast('تم إرسال رابط إعادة التعيين إلى ' + email, 'success'); }
    catch (e) { UI.toast(Auth.mapError(e), 'error'); }
  }
};
