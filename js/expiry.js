/* Stock Pro — expiry monitoring, using calendar dates in Africa/Algiers. */
const ExpiryProducts = {
  today() { return new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Algiers",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()); },
  isExpired(value) { return /^\\d{4}-\\d{2}-\\d{2}$/.test(String(value||"")) && String(value)<this.today(); },
  async load() {
    const host=document.getElementById("expiry-products-list"); if(!host)return;
    UI.showLoading(true);
    try {
      const branches=Auth.role==="worker"?(Branches.items||[]).filter(b=>b.id===Auth.branchId):(Branches.items||[]);
      const rows=[];
      for(const branch of branches){
        const previous=Branches.activeId; if(Auth.role!=="worker")Branches.activeId=branch.id;
        let products=[]; try{products=await Database.getProducts();}finally{Branches.activeId=previous;}
        products.forEach(p=>{if(this.isExpired(p.expiryDate)&&Number(p.quantity)>0)rows.push({...p,branchName:branch.name||branch.id});});
      }
      rows.sort((a,b)=>String(a.expiryDate).localeCompare(String(b.expiryDate)));
      const badge=document.getElementById("nav-expiry-count"); if(badge){badge.textContent=String(rows.length);badge.style.display=rows.length?"":"none";}
      host.innerHTML=rows.length?'<div class="table-wrap"><table><thead><tr><th>المنتج</th><th>الفرع</th><th>تاريخ الانتهاء</th><th>الكمية المتبقية</th></tr></thead><tbody>'+rows.map(p=>'<tr><td><strong>'+UI.esc(p.name)+'</strong></td><td>'+UI.esc(p.branchName)+'</td><td class="text-danger">'+UI.esc(p.expiryDate)+'</td><td>'+Number(p.quantity)+'</td></tr>').join("")+'</tbody></table></div>':'<p class="muted">لا توجد منتجات منتهية الصلاحية بكميات متبقية.</p>';
    }catch(e){host.innerHTML='<p class="text-danger">'+UI.esc(Auth.mapError(e))+'</p>';}finally{UI.showLoading(false);}
  }
};
