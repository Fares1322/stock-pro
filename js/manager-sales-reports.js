/* Manager-only branch and worker sales reports. */
const ManagerSalesReports = {
  sales: [], expenses: [], products: [], workers: [], ready: false,
  async load(force=false) {
    if (Auth.role !== 'manager') return;
    if (!this.ready || force) {
      UI.showLoading(true);
      try {
        const [sales, expenses, products, workers] = await Promise.all([Database.getManagerSalesReports(), Database.getManagerExpensesReports(), Database.getManagerProductsReports(), Auth.getEmployees()]);
        this.sales = sales; this.expenses = expenses; this.products = products; this.workers = workers;
        this.fillSelectors(); this.ready = true;
      } catch(e) { UI.toast(Auth.mapError(e), 'error'); }
      finally { UI.showLoading(false); }
    }
    this.render();
  },
  fillSelectors() {
    const branch=document.getElementById('msr-branch');
    const worker=document.getElementById('msr-worker');
    if(branch) branch.innerHTML=(Branches.items||[]).map(b=>`<option value="${UI.esc(b.id)}">${UI.esc(b.name)}</option>`).join('');
    if(worker) worker.innerHTML='<option value="">كل العمال</option>'+(this.workers||[]).map(w=>`<option value="${UI.esc(w.id)}">${UI.esc(w.name||w.email||w.id)}</option>`).join('');
  },
  setPeriod(period) {
    const now=new Date();
    const localDate=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    let from='', to=localDate(now);
    if(period==='today') from=to;
    else if(period==='week') { const day=(now.getDay()+6)%7; const start=new Date(now); start.setDate(now.getDate()-day); from=localDate(start); }
    else if(period==='month') from=localDate(new Date(now.getFullYear(),now.getMonth(),1));
    else { to=''; }
    const fromEl=document.getElementById('msr-from'), toEl=document.getElementById('msr-to');
    if(fromEl) fromEl.value=from; if(toEl) toEl.value=to;
    this.render();
  },
  scopeChanged() {
    const scope=document.getElementById('msr-scope')?.value || 'branch';
    document.getElementById('msr-branch-wrap').style.display=scope==='branch'?'':'none';
    document.getElementById('msr-worker-wrap').style.display=scope==='worker'?'':'none';
    this.render();
  },
  filtered() {
    const scope=document.getElementById('msr-scope')?.value||'branch';
    const branch=document.getElementById('msr-branch')?.value;
    const worker=document.getElementById('msr-worker')?.value;
    const from=document.getElementById('msr-from')?.value;
    const to=document.getElementById('msr-to')?.value;
    return this.sales.filter(s=>{
      if(scope==='branch' && s.branchId!==branch) return false;
      if(scope==='worker' && worker && s.workerUid!==worker) return false;
      if(from && new Date(s.date)<new Date(from+'T00:00:00')) return false;
      if(to && new Date(s.date)>new Date(to+'T23:59:59.999')) return false;
      return true;
    });
  },
  grouped(rows) {
    const branchMap = new Map();
    rows.forEach(s => {
      const branchKey = String(s.branchId || s.branchName || 'unknown-branch');
      if (!branchMap.has(branchKey)) branchMap.set(branchKey, {name:s.branchName||'فرع غير محدد', total:0, invoices:0, units:0, workers:new Map()});
      const branch = branchMap.get(branchKey);
      const invoiceTotal = Number(s.total)||0;
      const invoiceUnits = (s.items||[]).reduce((n,i)=>n+(Number(i.quantity)||0),0);
      branch.total += invoiceTotal; branch.invoices += 1; branch.units += invoiceUnits;
      const workerKey = String(s.workerUid || ('unassigned:'+(s.workerName||'غير محدد')));
      if (!branch.workers.has(workerKey)) branch.workers.set(workerKey,{name:s.workerName||'غير محدد',total:0,invoices:0,units:0});
      const worker = branch.workers.get(workerKey);
      worker.total += invoiceTotal; worker.invoices += 1; worker.units += invoiceUnits;
    });
    return [...branchMap.values()];
  },
  dateFiltered(list) {
    const from=document.getElementById('msr-from')?.value;
    const to=document.getElementById('msr-to')?.value;
    return (list||[]).filter(item=>{
      const time=new Date(item.date||0).getTime();
      if(!Number.isFinite(time)) return false;
      if(from && time<new Date(from+'T00:00:00').getTime()) return false;
      if(to && time>new Date(to+'T23:59:59.999').getTime()) return false;
      return true;
    });
  },
  selectedBranchIds(rows) {
    const scope=document.getElementById('msr-scope')?.value||'branch';
    if(scope==='branch') return new Set([document.getElementById('msr-branch')?.value].filter(Boolean));
    if(scope==='worker') {
      const workerId=document.getElementById('msr-worker')?.value;
      const worker=(this.workers||[]).find(w=>w.id===workerId);
      const ids=new Set();
      if(worker?.branchId) ids.add(worker.branchId);
      rows.forEach(s=>{ if(s.branchId) ids.add(s.branchId); });
      return ids;
    }
    return new Set((Branches.items||[]).map(b=>b.id));
  },
  financialSummary(rows) {
    // Worker-only filtering cannot fairly allocate branch-wide expenses; avoid presenting a misleading net profit.
    if ((document.getElementById('msr-scope')?.value||'branch') === 'worker') {
      return {branches:[],totals:{sales:0,cost:0,expenses:0,invoices:0,units:0,missingCostInvoices:0,gross:0,net:0},workerScope:true};
    }
    const branchIds=this.selectedBranchIds(rows);
    const expenses=this.dateFiltered(this.expenses).filter(e=>branchIds.has(e.branchId));
    const branchMap=new Map();
    const ensure=(id,name)=>{
      if(!branchMap.has(id)) branchMap.set(id,{id,name:name||'فرع غير محدد',sales:0,cost:0,invoices:0,expenses:0,units:0,missingCostInvoices:0});
      return branchMap.get(id);
    };
    (Branches.items||[]).forEach(b=>{ if(branchIds.has(b.id)) ensure(b.id,b.name); });
    rows.forEach(s=>{
      const id=s.branchId||'__unknown__'; const b=ensure(id,s.branchName);
      b.sales+=Number(s.total)||0;
      if(s.cost===undefined || s.cost===null || !Number.isFinite(Number(s.cost))) b.missingCostInvoices+=1;
      else b.cost+=Number(s.cost)||0;
      b.invoices+=1;
      b.units+=(s.items||[]).reduce((n,i)=>n+(Number(i.quantity)||0),0);
    });
    expenses.forEach(e=>{ const b=ensure(e.branchId,e.branchName); b.expenses+=Number(e.amount)||0; });
    const branches=[...branchMap.values()].map(b=>({...b,gross:b.sales-b.cost,net:b.sales-b.cost-b.expenses}));
    const totals=branches.reduce((a,b)=>({sales:a.sales+b.sales,cost:a.cost+b.cost,expenses:a.expenses+b.expenses,invoices:a.invoices+b.invoices,units:a.units+b.units,missingCostInvoices:a.missingCostInvoices+b.missingCostInvoices}),{sales:0,cost:0,expenses:0,invoices:0,units:0,missingCostInvoices:0});
    totals.gross=totals.sales-totals.cost; totals.net=totals.gross-totals.expenses;
    return {branches,totals};
  },
  stockSummary() {
    const selected=this.selectedBranchIds(this.filtered());
    const map=new Map();
    (Branches.items||[]).forEach(b=>{ if(selected.has(b.id)) map.set(b.id,{id:b.id,name:b.name,products:0,units:0,low:0,stockCost:0,stockRetail:0}); });
    (this.products||[]).forEach(p=>{
      if(!selected.has(p.branchId)) return;
      const b=map.get(p.branchId); if(!b) return;
      const qty=Number(p.quantity)||0; b.products++; b.units+=qty;
      if(qty <= (p.minStock ?? 5)) b.low++;
      b.stockCost+=qty*(Number(p.buyPrice)||0); b.stockRetail+=qty*(Number(p.sellPrice)||0);
    });
    const rows=[...map.values()];
    return {rows,totals:rows.reduce((a,b)=>({products:a.products+b.products,units:a.units+b.units,low:a.low+b.low,stockCost:a.stockCost+b.stockCost,stockRetail:a.stockRetail+b.stockRetail}),{products:0,units:0,low:0,stockCost:0,stockRetail:0})};
  },
  stockTable(stock) {
    const money=v=>StockProExport.money(v);
    if(!stock.rows.length) return '<p class="muted">لا توجد فروع ضمن هذا التقرير.</p>';
    return `<div class="table-wrap"><table><thead><tr><th>الفرع</th><th>عدد المنتجات</th><th>القطع بالمخزون</th><th>منتجات منخفضة</th><th>قيمة الشراء للمخزون</th><th>القيمة بسعر البيع</th></tr></thead><tbody>${stock.rows.map(b=>`<tr><td>${UI.esc(b.name)}</td><td>${b.products}</td><td>${b.units}</td><td>${b.low}</td><td>${money(b.stockCost)}</td><td>${money(b.stockRetail)}</td></tr>`).join('')}<tr class="summary-total"><th>الإجمالي</th><th>${stock.totals.products}</th><th>${stock.totals.units}</th><th>${stock.totals.low}</th><th>${money(stock.totals.stockCost)}</th><th>${money(stock.totals.stockRetail)}</th></tr></tbody></table></div>`;
  },
  financialTable(finance) {
    const money=v=>StockProExport.money(v);
    const rows=finance.branches;
    if(!rows.length) return '<p class="muted">لا توجد فروع ضمن هذا التقرير.</p>';
    return `<div class="table-wrap"><table><thead><tr><th>الفرع</th><th>المبيعات</th><th>تكلفة المباع</th><th>الربح الإجمالي</th><th>المصاريف</th><th>صافي الربح</th></tr></thead><tbody>${rows.map(b=>`<tr><td>${UI.esc(b.name)}</td><td>${money(b.sales)}</td><td>${money(b.cost)}</td><td>${money(b.gross)}</td><td>${money(b.expenses)}</td><td class="${b.net<0?'text-danger':'text-success'}">${money(b.net)}</td></tr>`).join('')}<tr class="summary-total"><th>الإجمالي</th><th>${money(finance.totals.sales)}</th><th>${money(finance.totals.cost)}</th><th>${money(finance.totals.gross)}</th><th>${money(finance.totals.expenses)}</th><th>${money(finance.totals.net)}</th></tr></tbody></table></div>`;
  },
  summaryTable(rows) {
    const branches=this.grouped(rows);
    if (!branches.length) return '<p class="muted">لا توجد بيانات مطابقة للفترة والاختيار المحدد.</p>';
    const money=v=>StockProExport.money(v);
    let html='<div class="table-wrap"><table><thead><tr><th>الفرع</th><th>العامل</th><th>الفواتير</th><th>القطع المباعة</th><th>مبيعات العامل</th><th>إجمالي مبيعات الفرع</th></tr></thead><tbody>';
    branches.forEach(branch=>{
      const workers=[...branch.workers.values()];
      workers.forEach((worker,index)=>{
        html+='<tr>';
        if(index===0) html+=`<td rowspan="${workers.length}" style="vertical-align:middle;font-weight:700">${UI.esc(branch.name)}</td>`;
        html+=`<td>${UI.esc(worker.name)}</td><td>${worker.invoices}</td><td>${worker.units}</td><td>${money(worker.total)}</td>`;
        if(index===0) html+=`<td rowspan="${workers.length}" style="vertical-align:middle;font-weight:700">${money(branch.total)}</td>`;
        html+='</tr>';
      });
      html+=`<tr class="summary-total"><td colspan="2">مجموع ${UI.esc(branch.name)}</td><td>${branch.invoices}</td><td>${branch.units}</td><td>—</td><td>${money(branch.total)}</td></tr>`;
    });
    const total=rows.reduce((a,s)=>a+(Number(s.total)||0),0);
    const units=rows.reduce((a,s)=>a+(s.items||[]).reduce((n,i)=>n+(Number(i.quantity)||0),0),0);
    html+=`</tbody><tfoot><tr><th colspan="2">الإجمالي العام</th><th>${rows.length}</th><th>${units}</th><th>—</th><th>${money(total)}</th></tr></tfoot></table></div>`;
    return html;
  },
  render() {
    const host=document.getElementById('msr-results'); if(!host || Auth.role!=='manager') return;
    const rows=this.filtered();
    const finance=this.financialSummary(rows);
    const stock=this.stockSummary();
    const total=rows.reduce((a,s)=>a+(Number(s.total)||0),0);
    const units=rows.reduce((a,s)=>a+(s.items||[]).reduce((n,i)=>n+(Number(i.quantity)||0),0),0);
    const unassigned=rows.filter(s=>!s.workerUid).length;
    const money=v=>StockProExport.money(v);
    host.innerHTML=`<div class="stats-grid" style="margin:18px 0"><div class="stat-card"><div class="stat-label">عدد الفواتير</div><div class="stat-value">${rows.length}</div></div><div class="stat-card"><div class="stat-label">عدد القطع المباعة</div><div class="stat-value">${units}</div></div><div class="stat-card highlight"><div class="stat-label">إجمالي المبيعات</div><div class="stat-value">${money(total)}</div></div><div class="stat-card"><div class="stat-label">تكلفة المنتجات المباعة</div><div class="stat-value">${money(finance.totals.cost)}</div></div><div class="stat-card"><div class="stat-label">الربح الإجمالي</div><div class="stat-value">${money(finance.totals.gross)}</div></div><div class="stat-card"><div class="stat-label">مصاريف الفروع</div><div class="stat-value">${money(finance.totals.expenses)}</div></div><div class="stat-card highlight"><div class="stat-label">صافي الربح</div><div class="stat-value ${finance.totals.net<0?'text-danger':'text-success'}">${money(finance.totals.net)}</div></div></div>${unassigned?`<p class="muted">تنبيه: ${unassigned} فاتورة لا تحتوي على معرّف العامل، لذلك تظهر ضمن «غير محدد».</p>`:''}${finance.workerScope?'<p class="muted">عند عرض تقرير عامل محدد، نعرض مبيعاته فقط ولا نحسب صافي ربحه؛ لأن مصاريف الفرع مشتركة ولا يمكن نسبتها لعامل واحد بدقة.</p>':''}${finance.totals.missingCostInvoices?`<p class="text-danger">تنبيه: تكلفة المنتجات غير محفوظة في ${finance.totals.missingCostInvoices} فاتورة قديمة؛ لذلك صافي الربح المعروض تقديري وغير مكتمل لهذه الفواتير.</p>`:''}<h3>الملخص المالي حسب الفرع</h3>${this.financialTable(finance)}<h3 style="margin-top:22px">مقارنة المخزون الحالي بين الفروع</h3>${this.stockTable(stock)}<h3 style="margin-top:22px">أداء العمال والفروع</h3>${this.summaryTable(rows)}<p class="muted" style="margin-top:10px">طريقة الحساب: صافي الربح = المبيعات − تكلفة المنتجات المباعة − المصاريف. لا تُطرح المشتريات مرة ثانية حتى لا تُحسب تكلفة المخزون غير المباع مرتين. المصاريف تُحسب على مستوى الفرع ولا تُنسب إلى عامل بعينه.</p>`;
  },
  async export(format) {
    if(Auth.role!=='manager') return;
    const rows=this.filtered();
    const finance=this.financialSummary(rows);
    const stock=this.stockSummary();
    if(!rows.length && !finance.branches.some(b=>b.expenses>0) && !stock.rows.length) return UI.toast('لا توجد بيانات لتصديرها','error');
    const scope=document.getElementById('msr-scope')?.value||'branch';
    const label=scope==='all'?'جميع الفروع':scope==='worker'?(document.getElementById('msr-worker')?.value?'العامل المحدد':'مبيعات جميع العمال'):'الفرع المحدد';
    const total=rows.reduce((a,s)=>a+(Number(s.total)||0),0);
    const body=rows.map(s=>`<section style="margin:0 0 20px;page-break-inside:avoid;border:1px solid #d8dee8;border-radius:10px;padding:16px"><div style="display:flex;justify-content:space-between;gap:12px"><b>رقم الفاتورة: ${StockProExport.esc(s.invoiceNo||s.id)}</b><span>${StockProExport.esc(s.date?new Date(s.date).toLocaleString('ar-DZ'):'')}</span></div><p style="margin:8px 0;color:#475467">الفرع: ${StockProExport.esc(s.branchName||'—')} · العامل: ${StockProExport.esc(s.workerName||'غير محدد')}</p><table style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr style="background:#edf2f7"><th style="padding:9px;border:1px solid #d8dee8">المنتج</th><th style="padding:9px;border:1px solid #d8dee8">الكمية</th><th style="padding:9px;border:1px solid #d8dee8">سعر الوحدة</th><th style="padding:9px;border:1px solid #d8dee8">الإجمالي</th></tr></thead><tbody>${(s.items||[]).map(i=>`<tr><td style="padding:8px;border:1px solid #d8dee8">${StockProExport.esc(i.name)}</td><td style="padding:8px;border:1px solid #d8dee8">${Number(i.quantity)||0}</td><td style="padding:8px;border:1px solid #d8dee8">${StockProExport.money(i.sellPrice)}</td><td style="padding:8px;border:1px solid #d8dee8">${StockProExport.money(i.lineTotal??(Number(i.quantity||0)*Number(i.sellPrice||0)))}</td></tr>`).join('')}</tbody></table><div style="margin-top:10px;text-align:left;font-size:17px;font-weight:bold">مجموع الفاتورة: ${StockProExport.money(s.total)}</div></section>`).join('');
    const from=document.getElementById('msr-from')?.value||'كل الفترات'; const to=document.getElementById('msr-to')?.value||'حتى اليوم';
    const summary=this.summaryTable(rows).replace(/class="table-wrap"/g,'style="overflow:visible;margin:16px 0"');
    const financeTable=this.financialTable(finance).replace(/class="table-wrap"/g,'style="overflow:visible;margin:16px 0"');
    const stockTable=this.stockTable(stock).replace(/class="table-wrap"/g,'style="overflow:visible;margin:16px 0"');
    const financialCards=`<div style="display:flex;flex-wrap:wrap;gap:10px;margin:16px 0"><div>المبيعات: <b>${StockProExport.money(finance.totals.sales)}</b></div><div>تكلفة المباع: <b>${StockProExport.money(finance.totals.cost)}</b></div><div>الربح الإجمالي: <b>${StockProExport.money(finance.totals.gross)}</b></div><div>المصاريف: <b>${StockProExport.money(finance.totals.expenses)}</b></div><div>صافي الربح: <b>${StockProExport.money(finance.totals.net)}</b></div></div>`;
    const inner=`<div style="padding:16px;background:#f5f7fa;border-radius:10px;margin-bottom:20px"><h2 style="margin:0 0 8px;color:#132b46">${label}</h2><div>الفترة: ${StockProExport.esc(from)} — ${StockProExport.esc(to)}</div><div>عدد الفواتير: ${rows.length} · إجمالي المبيعات: <b>${StockProExport.money(total)}</b></div></div><h3>الملخص المالي حسب الفرع</h3>${financialCards}${financeTable}<h3>مقارنة المخزون الحالي بين الفروع</h3>${stockTable}<h3>ملخص الفروع والعمال</h3>${summary}<h3>تفاصيل الفواتير</h3>${body}<div style="padding:18px;background:#132b46;color:#fff;border-radius:8px;font-size:22px;font-weight:bold">المجموع النهائي لجميع الفواتير: ${StockProExport.money(total)}</div>`;
    const title='تقرير مبيعات العمال والفروع';
    try { if(format==='print') await StockProExport.print(title,inner); else await StockProExport.capture(title,inner,format); }
    catch(e){ UI.toast(e.message||'تعذر إنشاء التقرير','error'); }
  }
};
