/* Stock Pro Finance: manager-only cash and customer receivables ledger. */
const Finance = {
  ref(name) {
    if (Auth.role !== "manager" || !Auth.uid()) throw new Error("الإدارة المالية للمدير فقط");
    return db.collection("users").doc(Auth.uid()).collection(name);
  },
  async load() {
    if (Auth.role !== "manager") return;
    try {
      const [debtsSnap, cashSnap] = await Promise.all([
        this.ref("customerDebts").orderBy("createdAt", "desc").get(),
        this.ref("cashLedger").orderBy("date", "desc").limit(300).get()
      ]);
      this.debts = debtsSnap.docs.map(d => ({id:d.id,...d.data()}));
      this.cash = cashSnap.docs.map(d => ({id:d.id,...d.data()}));
      this.render();
    } catch (e) { UI.toast(Auth.mapError(e), "error"); }
  },
  debts: [], cash: [],
  async addDebt(e) {
    e.preventDefault();
    const name = document.getElementById("finance-debtor").value.trim();
    const amount = Number(document.getElementById("finance-debt-amount").value);
    const note = document.getElementById("finance-debt-note").value.trim();
    if (!name || !Number.isFinite(amount) || amount <= 0) return UI.toast("أدخل اسم الزبون ومبلغاً صحيحاً", "error");
    try {
      const now = new Date().toISOString();
      const ref = await this.ref("customerDebts").add({customerName:name, originalAmount:amount, paidAmount:0, remainingAmount:amount, note, status:"open", createdAt:firebase.firestore.FieldValue.serverTimestamp(), date:now});
      await this.ref("cashLedger").add({type:"receivable", direction:"outstanding", amount:0, date:now, debtId:ref.id, description:"تسجيل دين على "+name});
      e.target.reset(); UI.toast("تم تسجيل الدين", "success"); await this.load();
    } catch (err) { UI.toast(Auth.mapError(err), "error"); }
  },
  async payDebt(id) {
    const debt = this.debts.find(x=>x.id===id); if (!debt) return;
    const raw = prompt("المبلغ المدفوع الآن (المتبقي: "+UI.money(debt.remainingAmount)+")");
    if (raw===null) return;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount<=0 || amount>Number(debt.remainingAmount)) return UI.toast("المبلغ غير صحيح أو يتجاوز الدين المتبقي", "error");
    try {
      const now = new Date().toISOString(), debtRef=this.ref("customerDebts").doc(id), paymentRef=this.ref("debtPayments").doc(), cashRef=this.ref("cashLedger").doc();
      await db.runTransaction(async tx=>{
        const snap=await tx.get(debtRef); if(!snap.exists) throw new Error("الدين غير موجود");
        const d=snap.data(), remain=Number(d.remainingAmount)||0;
        if(amount>remain) throw new Error("تم تحديث الدين؛ أعد المحاولة");
        const paid=(Number(d.paidAmount)||0)+amount, left=Math.max(0,remain-amount);
        tx.update(debtRef,{paidAmount:paid,remainingAmount:left,status:left===0?"paid":"partial",updatedAt:firebase.firestore.FieldValue.serverTimestamp()});
        tx.set(paymentRef,{debtId:id,customerName:d.customerName,amount,date:now,createdAt:firebase.firestore.FieldValue.serverTimestamp()});\n        tx.set(cashRef,{type:"debt_payment",direction:"in",amount,date:now,debtId:id,description:"تسديد دين · "+d.customerName,createdAt:firebase.firestore.FieldValue.serverTimestamp()});
      });
      await this.ref("cashLedger").add({type:"debt_payment",direction:"in",amount,date:now,debtId:id,description:"تسديد دين · "+debt.customerName});
      UI.toast("تم تسجيل التسديد", "success"); await this.load();
    } catch(err){UI.toast(Auth.mapError(err),"error");}
  },
  async addCash(e) {
    e.preventDefault();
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
    const dl=document.getElementById("finance-debts");
    if(dl) dl.innerHTML=this.debts.length?'<div class="table-wrap"><table><thead><tr><th>الزبون</th><th>أصل الدين</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th><th>إجراء</th></tr></thead><tbody>'+this.debts.map(d=>'<tr><td>'+UI.esc(d.customerName)+'</td><td>'+UI.money(d.originalAmount)+'</td><td>'+UI.money(d.paidAmount)+'</td><td>'+UI.money(d.remainingAmount)+'</td><td>'+(d.remainingAmount<=0?'مسدد':d.paidAmount>0?'جزئي':'مفتوح')+'</td><td>'+(d.remainingAmount>0?'<button class="btn btn-sm btn-primary" onclick="Finance.payDebt(\''+d.id+'\')">تسجيل تسديد</button>':'—')+'</td></tr>').join("")+'</tbody></table></div>':UI.emptyState("لا توجد ديون مسجلة","🤝");
    const cl=document.getElementById("finance-cash-list");
    if(cl) cl.innerHTML=this.cash.length?'<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>البيان</th><th>داخل</th><th>خارج</th></tr></thead><tbody>'+this.cash.map(x=>'<tr><td>'+UI.formatDate(x.date)+'</td><td>'+UI.esc(x.description||"")+'</td><td>'+(x.direction==="in"?UI.money(x.amount):"—")+'</td><td>'+(x.direction==="out"?UI.money(x.amount):"—")+'</td></tr>').join("")+'</tbody></table></div>':UI.emptyState("لا توجد حركات صندوق","💵");
  }
};