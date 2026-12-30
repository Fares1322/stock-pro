/* Stock Pro Finance: branch debts, manager oversight and automatic closure on full payment. */
const Finance = {
  ref(name) {
    if (Auth.role !== "manager" || !Auth.uid()) throw new Error("الإدارة المالية للمدير فقط");
    return db.collection("users").doc(Auth.uid()).collection(name);
  },
  branchRef(branchId, name) {
    if (!Auth.uid() || !branchId) throw new Error("الفرع غير محدد");
    if (Auth.role === "worker" && branchId !== Auth.branchId) throw new Error("لا يمكنك التسجيل خارج فرعك");
    return db.collection("users").doc(Auth.uid()).collection("branches").doc(branchId).collection(name);
  },
  debts: [],
  cash: [],
  payments: [],
  workerDebts: [],
  workerDebtHistory: [],
  workerPayments: [],
  workerSearch: "",
  managerSearch: "",
  setWorkerSearch(value) { this.workerSearch = String(value || "").trim().toLocaleLowerCase(); this.renderWorker(); },
  setManagerSearch(value) { this.managerSearch = String(value || "").trim().toLocaleLowerCase(); this.render(); },
  matchesSearch(values, query) { return !query || values.some(value => String(value ?? "").toLocaleLowerCase().includes(query)); },
  async loadWorker() {
    if (Auth.role !== "worker" || !Auth.branchId) {
      UI.toast("تعذر تحديد حساب العامل أو الفرع", "error");
      return;
    }
    const host = document.getElementById("worker-debts-list");
    if (host) host.innerHTML = '<p class="muted">جاري تحميل قائمة المدينين...</p>';
    try {
      // Load debts independently. A failure reading the optional payment history
      // must never hide the debt list.
      const debtsSnap = await this.branchRef(Auth.branchId, "customerDebts").get();
      this.workerDebtHistory = debtsSnap.docs.map(d => ({id:d.id,...d.data()}))
        .sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
      this.workerDebts = this.workerDebtHistory
        .filter(d => Number(d.remainingAmount ?? d.originalAmount ?? 0) > 0);
      this.renderWorker();
      // Payment history is not required to render the active debtors list.
      try {
        const paymentsSnap = await this.branchRef(Auth.branchId, "debtPayments").get();
        this.workerPayments = paymentsSnap.docs.map(d=>({id:d.id,...d.data()}))
          .sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
        this.renderWorker();
      } catch (paymentError) {
        this.workerPayments = [];
        console.warn("Worker debt payment history unavailable:", paymentError);
      }
    } catch (e) {
      console.error("Worker debts load failed:", e);
      if (host) host.innerHTML = '<p class="muted">تعذر تحميل الديون. تحقق من صلاحية قراءة customerDebts في قواعد Firestore لهذا الفرع.</p>';
      UI.toast("تعذر تحميل قائمة الديون: " + (e.message || e.code || "خطأ غير معروف"), "error");
    }
  },
  async payWorkerDebt(id) {
    if (Auth.role !== "worker") return UI.toast("التسديد متاح للعامل فقط", "error");
    const debt = (this.workerDebts || []).find(x=>x.id===id);
    if (!debt) return UI.toast("الدين غير موجود أو تم تسديده", "error");
    const field = document.getElementById("worker-payment-" + id);
    const amount = Number(field?.value);
    const remain = Number(debt.remainingAmount)||0;
    if (!Number.isFinite(amount) || amount<=0 || amount>remain) return UI.toast("أدخل مبلغاً صحيحاً لا يتجاوز المتبقي", "error");
    try {
      const debtRef = this.branchRef(Auth.branchId, "customerDebts").doc(id);
      const paymentRef = this.branchRef(Auth.branchId, "debtPayments").doc();
      const now = new Date().toISOString();
      let left = 0;
      await db.runTransaction(async tx => {
        const snap = await tx.get(debtRef);
        if (!snap.exists) throw new Error("الدين غير موجود أو تم تسديده");
        const d = snap.data();
        const current = Number(d.remainingAmount)||0;
        if (amount>current || current<=0 || d.workerUid!==Auth.currentUser.uid) throw new Error("تعذّر تحديث الدين؛ حدّث القائمة وحاول مجدداً");
        left = Math.max(0,current-amount);
        const paid = (Number(d.paidAmount)||0)+amount;
        tx.update(debtRef,{
          paidAmount:paid, remainingAmount:left, status:left===0?"paid":"partial",
          updatedAt:firebase.firestore.FieldValue.serverTimestamp()
        });
        tx.set(paymentRef,{
          debtId:id, customerName:d.customerName||"", customerPhone:d.customerPhone||"", amount, remainingAfter:left,
          branchId:Auth.branchId, workerUid:Auth.currentUser.uid,
          workerName:Auth.profile?.employeeName||Auth.currentUser.email||"عامل",
          date:now, createdAt:firebase.firestore.FieldValue.serverTimestamp(),
          status:left===0?"paid_full":"partial"
        });
      });
      UI.toast(left===0?"تم تسديد الدين بالكامل":"تم تسجيل دفعة السداد", "success");
      if (typeof TelegramAlert !== "undefined") {
        const notified = await TelegramAlert.send({
          branchId:Auth.branchId,
          action:"تسديد دين",
          debtId:id,
          paymentAmount:amount
        });
        if (!notified) {
          console.error("Debt payment Telegram notification failed:", TelegramAlert.lastError);
          UI.toast("تم تسجيل السداد، لكن تعذّر إرسال إشعار Telegram: " + (TelegramAlert.lastError || "خطأ غير معروف"), "error");
        }
      } else {
        UI.toast("تم تسجيل السداد، لكن خدمة إشعارات Telegram غير محمّلة", "error");
      }
      await this.loadWorker();
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
  },
  renderWorker() {
    const debts = this.workerDebts || [];
    const total = debts.reduce((s,d)=>s+(Number(d.remainingAmount)||0),0);
    const count = new Set(debts.map(d=>String(d.customerName||"").trim().toLocaleLowerCase()).filter(Boolean)).size;
    const totalEl=document.getElementById("worker-debt-total");
    const countEl=document.getElementById("worker-debtor-count");
    if(totalEl) totalEl.textContent=UI.money(total);
    if(countEl) countEl.textContent=count.toLocaleString("ar-DZ");
    const query=this.workerSearch || "";
    const visibleDebts=debts.filter(d=>this.matchesSearch([d.customerName,d.customerPhone,d.note],query));
    const host=document.getElementById("worker-debts-list");
    if(host) host.innerHTML=visibleDebts.length?'<div class="table-wrap"><table><thead><tr><th>الزبون</th><th>أصل الدين</th><th>المسدّد</th><th>المتبقي</th><th>تسجيل سداد</th></tr></thead><tbody>'+
      visibleDebts.map(d=>'<tr><td>'+UI.esc(d.customerName||"—")+'</td><td>'+UI.money(d.originalAmount)+'</td><td>'+UI.money(d.paidAmount||0)+'</td><td>'+UI.money(d.remainingAmount)+'</td><td><div class="debt-payment-control"><input id="worker-payment-'+UI.esc(d.id)+'" type="number" min="0.01" max="'+Number(d.remainingAmount)+'" step="0.01" placeholder="مبلغ السداد" style="width:120px"><button class="btn btn-sm btn-primary" type="button" data-debt-id="'+UI.esc(d.id)+'" onclick="Finance.payWorkerDebt(this.dataset.debtId)">تأكيد</button></div></td></tr>').join("")+
      '</tbody></table></div>':UI.emptyState("لا توجد ديون متبقية","🤝");
    const history=document.getElementById("worker-debt-history");
    if(history) {
      const debtRows=(this.workerDebtHistory||[]).map(d=>({
        date:d.date, kind:"تسجيل دين", customer:d.customerName||"—",
        amount:Number(d.originalAmount)||0, remaining:Number(d.remainingAmount)||0,
        status:Number(d.remainingAmount)<=0?"مسدد بالكامل":Number(d.paidAmount)>0?"سداد جزئي":"مفتوح"
      }));
      const paymentRows=(this.workerPayments||[]).map(p=>({
        date:p.date, kind:"دفعة سداد", customer:p.customerName||"—",
        amount:Number(p.amount)||0, remaining:Number(p.remainingAfter)||0,
        status:p.status==="paid_full"?"اكتمل السداد":"سداد جزئي"
      }));
      const rows=[...debtRows.map((r,i)=>({...r,phone:(this.workerDebtHistory||[])[i]?.customerPhone||""})),...paymentRows.map(p=>({...p,phone:(this.workerDebtHistory||[]).find(d=>d.id===p.debtId)?.customerPhone||""}))].filter(r=>this.matchesSearch([r.customer,r.phone],this.workerSearch||"")).sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
      history.innerHTML=rows.length?'<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>العملية</th><th>الزبون</th><th>المبلغ</th><th>المتبقي</th><th>الحالة</th></tr></thead><tbody>'+
        rows.map(r=>'<tr><td>'+UI.formatDate(r.date)+'</td><td>'+UI.esc(r.kind)+'</td><td>'+UI.esc(r.customer)+'</td><td>'+UI.money(r.amount)+'</td><td>'+UI.money(r.remaining)+'</td><td>'+UI.esc(r.status)+'</td></tr>').join("")+
        '</tbody></table></div>':UI.emptyState("لا يوجد سجل ديون أو سداد بعد","📒");
    }
  },
  async load() {
    if (Auth.role !== "manager") return;
    try {
      const branchesSnap = await db.collection("users").doc(Auth.uid()).collection("branches").get();
      const branchRows = await Promise.all(branchesSnap.docs.map(async branchDoc => {
        const [debtsSnap, paymentsSnap] = await Promise.all([
          branchDoc.ref.collection("customerDebts").get(),
          branchDoc.ref.collection("debtPayments").get()
        ]);
        const branchName = branchDoc.data().name || branchDoc.id;
        return {
          debts: debtsSnap.docs.map(d => ({ id:d.id, ...d.data(), branchId:branchDoc.id, branchName, debtPath:"branch" })),
          payments: paymentsSnap.docs.map(d => ({ id:d.id, ...d.data(), branchId:branchDoc.id, branchName }))
        };
      }));
      const [legacySnap, legacyPaymentsSnap] = await Promise.all([
        this.ref("customerDebts").get(),
        this.ref("debtPayments").get()
      ]);
      let cashSnap = null;
      try { cashSnap = await this.ref("cashLedger").orderBy("date", "desc").limit(300).get(); }
      catch (cashError) { console.warn("Cash ledger unavailable; debt records will still load:", cashError); }
      const legacy = legacySnap.docs.map(d => ({ id:d.id, ...d.data(), branchName:"سجل سابق", debtPath:"legacy" }));
      const legacyPayments = legacyPaymentsSnap.docs.map(d => ({ id:d.id, ...d.data(), branchName:"سجل سابق" }));
      this.debts = [...branchRows.flatMap(x => x.debts), ...legacy].sort((a,b) => String(b.date || "").localeCompare(String(a.date || "")));
      this.payments = [...branchRows.flatMap(x => x.payments), ...legacyPayments].sort((a,b) => String(b.date || "").localeCompare(String(a.date || "")));
      this.cash = cashSnap ? cashSnap.docs.map(d => ({id:d.id,...d.data()})).filter(x => x.direction === "in" || x.direction === "out") : [];
      this.render();
    } catch (e) { UI.toast(Auth.mapError(e), "error"); }
  },
  async addDebt(e) {
    e.preventDefault();
    if (Auth.role !== "worker" || !Auth.branchId) return UI.toast("تسجيل الديون متاح للعامل في فرعه فقط", "error");
    const name = document.getElementById("worker-debtor").value.trim();
    const phone = document.getElementById("worker-debtor-phone").value.trim();
    const amount = Number(document.getElementById("worker-debt-amount").value);
    const note = document.getElementById("worker-debt-note").value.trim();
    if (!name || !Number.isFinite(amount) || amount <= 0) return UI.toast("أدخل اسم الزبون ومبلغاً صحيحاً", "error");
    try {
      const branchSnap = await db.collection("users").doc(Auth.uid()).collection("branches").doc(Auth.branchId).get();
      const branchName = branchSnap.exists ? (branchSnap.data().name || Auth.branchId) : Auth.branchId;
      const workerName = Auth.profile?.employeeName || Auth.currentUser?.email || "عامل";
      const now = new Date().toISOString();
      const payload = {
        customerName:name, customerPhone:phone, originalAmount:amount, paidAmount:0, remainingAmount:amount,
        note, status:"open", branchId:Auth.branchId, branchName,
        workerUid:Auth.currentUser.uid, workerName,
        createdAt:firebase.firestore.FieldValue.serverTimestamp(), date:now
      };
      const ref = await this.branchRef(Auth.branchId, "customerDebts").add(payload);
      e.target.reset();
      UI.toast("تم تسجيل الدين بنجاح", "success");
      await this.loadWorker();
      if (typeof TelegramAlert !== "undefined") {
        try { await TelegramAlert.send({ branchId:Auth.branchId, action:"تسجيل دين جديد", debtId:ref.id }); }
        catch (notifyError) { console.warn("Debt notification failed", notifyError); }
      }
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
  },
  async payDebt(id) {
    if (Auth.role !== "manager") return UI.toast("التسديد متاح للمدير فقط", "error");
    const debt = this.debts.find(x=>x.id===id); if (!debt) return;
    // Android WebViews may block window.prompt; collect payment in the page itself.
    const field = document.getElementById("debt-payment-" + id);
    const amount = Number(field ? field.value : 0);
    if (!Number.isFinite(amount) || amount<=0 || amount>Number(debt.remainingAmount)) return UI.toast("المبلغ غير صحيح أو يتجاوز الدين المتبقي", "error");
    try {
      const now = new Date().toISOString();
      const debtCol = debt.debtPath === "branch" ? this.branchRef(debt.branchId, "customerDebts") : this.ref("customerDebts");
      const paymentCol = debt.debtPath === "branch" ? this.branchRef(debt.branchId, "debtPayments") : this.ref("debtPayments");
      const debtRef = debtCol.doc(id), paymentRef = paymentCol.doc(), cashRef = this.ref("cashLedger").doc();
      let paymentDetails = null;
      await db.runTransaction(async tx => {
        const snap = await tx.get(debtRef);
        if (!snap.exists) throw new Error("الدين غير موجود أو تم تسديده مسبقاً");
        const d = snap.data(), remain = Number(d.remainingAmount) || 0;
        if (amount > remain || remain <= 0) throw new Error("تم تحديث الدين؛ أعد المحاولة");
        const paid = (Number(d.paidAmount) || 0) + amount;
        const left = Math.max(0, remain - amount);
        paymentDetails = { customerName:d.customerName || debt.customerName, left, branchId:d.branchId || debt.branchId || "" };
        if (left === 0) tx.delete(debtRef);
        else tx.update(debtRef, { paidAmount:paid, remainingAmount:left, status:"partial", updatedAt:firebase.firestore.FieldValue.serverTimestamp() });
        tx.set(paymentRef, {
          debtId:id, customerName:d.customerName || "", customerPhone:d.customerPhone || "", amount, remainingAfter:left,
          branchId:d.branchId || debt.branchId || "", workerUid:d.workerUid || "",
          workerName:d.workerName || "", date:now,
          createdAt:firebase.firestore.FieldValue.serverTimestamp(),
          status:left === 0 ? "paid_full" : "partial"
        });
        tx.set(cashRef, {
          type:"debt_payment", direction:"in", amount, date:now, debtId:id,
          description:"تسديد دين · "+(d.customerName || ""),
          createdAt:firebase.firestore.FieldValue.serverTimestamp()
        });
      });
      UI.toast(paymentDetails?.left === 0 ? "تم التسديد الكامل وحذف الدين من القائمة مع حفظ سجل التسديد" : "تم تسجيل التسديد الجزئي", "success");
      if (paymentDetails?.branchId && typeof TelegramAlert !== "undefined") {
        await TelegramAlert.send({ branchId:paymentDetails.branchId, action:"تسديد دين", details:(paymentDetails.customerName || "زبون")+" · "+UI.money(amount)+" · المتبقي: "+UI.money(paymentDetails.left) });
      }
      await this.load();
    } catch(err) { UI.toast(Auth.mapError(err), "error"); }
  },
  async addCash(e) {
    e.preventDefault();
    if (Auth.role !== "manager") return;
    const direction=document.getElementById("finance-cash-direction").value;
    const amount=Number(document.getElementById("finance-cash-amount").value);
    const description=document.getElementById("finance-cash-description").value.trim();
    if(!Number.isFinite(amount)||amount<=0||!description) return UI.toast("أدخل البيان والمبلغ", "error");
    try {
      await this.ref("cashLedger").add({type:"manual",direction,amount,description,date:new Date().toISOString(),createdAt:firebase.firestore.FieldValue.serverTimestamp()});
      e.target.reset(); UI.toast("تم تسجيل حركة الصندوق", "success"); await this.load();
    } catch(err){UI.toast(Auth.mapError(err),"error");}
  },
  render() {
    const outstanding=this.debts.reduce((s,d)=>s+(Number(d.remainingAmount)||0),0);
    const received=this.cash.filter(x=>x.direction==="in").reduce((s,x)=>s+(Number(x.amount)||0),0);
    const paid=this.cash.filter(x=>x.direction==="out").reduce((s,x)=>s+(Number(x.amount)||0),0);
    const cash=document.getElementById("finance-cash-balance"), debt=document.getElementById("finance-debt-total");
    if(cash) cash.textContent=UI.money(received-paid);
    if(debt) debt.textContent=UI.money(outstanding);
    const query=this.managerSearch || "";
    const visibleDebts=this.debts.filter(d=>this.matchesSearch([d.customerName,d.customerPhone,d.branchName,d.workerName,d.note],query));
    const visiblePayments=this.payments.filter(p=>this.matchesSearch([p.customerName,p.customerPhone,p.branchName,p.workerName],query));
    const dl=document.getElementById("finance-debts");
    if(dl) dl.innerHTML=visibleDebts.length?'<div class="table-wrap"><table><thead><tr><th>الزبون</th><th>الفرع</th><th>العامل</th><th>أصل الدين</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th><th>إجراء</th></tr></thead><tbody>'+visibleDebts.map(d=>'<tr><td>'+UI.esc(d.customerName)+'</td><td>'+UI.esc(d.branchName || "—")+'</td><td>'+UI.esc(d.workerName || "—")+'</td><td>'+UI.money(d.originalAmount)+'</td><td>'+UI.money(d.paidAmount)+'</td><td>'+UI.money(d.remainingAmount)+'</td><td>'+(d.remainingAmount<=0?'مسدد':d.paidAmount>0?'جزئي':'مفتوح')+'</td><td>'+(d.remainingAmount>0?'<div class="debt-payment-control"><input id="debt-payment-'+UI.esc(d.id)+'" type="number" min="0.01" max="'+Number(d.remainingAmount)+'" step="0.01" placeholder="مبلغ التسديد" style="width:120px" /><button class="btn btn-sm btn-primary" data-debt-id="'+UI.esc(d.id)+'" onclick="Finance.payDebt(this.dataset.debtId)">تأكيد التسديد</button></div>':'—')+'</td></tr>').join("")+'</tbody></table></div>':UI.emptyState("لا توجد ديون مسجلة","🤝");
    const ph=document.getElementById("finance-payment-history");
    if(ph) ph.innerHTML=visiblePayments.length?'<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>الزبون</th><th>الفرع</th><th>العامل</th><th>المبلغ المسدد</th><th>المتبقي بعد التسديد</th><th>الحالة</th></tr></thead><tbody>'+visiblePayments.map(p=>'<tr><td>'+UI.formatDate(p.date)+'</td><td>'+UI.esc(p.customerName||"")+'</td><td>'+UI.esc(p.branchName||"—")+'</td><td>'+UI.esc(p.workerName||"—")+'</td><td>'+UI.money(p.amount)+'</td><td>'+UI.money(p.remainingAfter||0)+'</td><td>'+(p.status==="paid_full"?"تسديد كامل":"جزئي")+'</td></tr>').join("")+'</tbody></table></div>':UI.emptyState("لا توجد تسديدات محفوظة","💳");
    const cl=document.getElementById("finance-cash-list");
    if(cl) cl.innerHTML=this.cash.length?'<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>البيان</th><th>داخل</th><th>خارج</th></tr></thead><tbody>'+this.cash.map(x=>'<tr><td>'+UI.formatDate(x.date)+'</td><td>'+UI.esc(x.description||"")+'</td><td>'+(x.direction==="in"?UI.money(x.amount):"—")+'</td><td>'+(x.direction==="out"?UI.money(x.amount):"—")+'</td></tr>').join("")+'</tbody></table></div>':UI.emptyState("لا توجد حركات صندوق","💵");
  }
};
