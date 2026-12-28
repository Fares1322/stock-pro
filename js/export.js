/* StockPro - Arabic PNG / PDF / Print exports */
const StockProExport = {
  esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  },
  money(value) {
    try { return new Intl.NumberFormat('ar-DZ', { maximumFractionDigits: 2 }).format(Number(value)||0) + ' دج'; }
    catch (_) { return (Number(value)||0) + ' دج'; }
  },
  shell(title, inner) {
    const stage=document.createElement('div');
    stage.dir='rtl';
    stage.style.cssText='position:fixed;left:-100000px;top:0;width:900px;background:#fff;z-index:-1;';
    stage.innerHTML=`<div id="stockpro-export-paper" style="box-sizing:border-box;width:900px;padding:42px;background:#fff;color:#172033;font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right;line-height:1.65">
      <header style="display:flex;justify-content:space-between;align-items:center;border-bottom:4px solid #c49a42;padding-bottom:18px;margin-bottom:26px">
        <div><div style="font-size:30px;font-weight:800;color:#132b46">StockPro</div><div style="font-size:14px;color:#687386">نظام إدارة المحلات والمخزون</div></div>
        <div style="font-size:24px;font-weight:700;color:#132b46">${this.esc(title)}</div>
      </header>
      ${inner}
      <footer style="margin-top:32px;padding-top:14px;border-top:1px solid #d9dee7;color:#667085;font-size:13px;text-align:center">تم إنشاء هذا المستند بواسطة StockPro · ${new Date().toLocaleString('ar-DZ')}</footer>
    </div>`;
    document.body.appendChild(stage); return stage;
  },
  async capture(title, inner, format) {
    if (typeof html2canvas !== 'function') throw new Error('مكتبة إنشاء الصور غير متاحة. تحقق من الاتصال بالإنترنت ثم أعد المحاولة.');
    const stage=this.shell(title,inner); const paper=stage.querySelector('#stockpro-export-paper');
    try {
      const canvas=await html2canvas(paper,{scale:2,backgroundColor:'#ffffff',useCORS:true,logging:false,windowWidth:1000});
      const filename=`StockPro-${format}-${Date.now()}`;
      if(format==='png'){
        const a=document.createElement('a'); a.href=canvas.toDataURL('image/png'); a.download=filename+'.png'; a.click();
      } else {
        if(!window.jspdf?.jsPDF) throw new Error('مكتبة PDF غير متاحة.');
        const {jsPDF}=window.jspdf; const pdf=new jsPDF({orientation:'p',unit:'mm',format:'a4',compress:true});
        const pageW=210, pageH=297, margin=8, usableW=pageW-margin*2, usableH=pageH-margin*2;
        const sliceH=Math.floor(canvas.width*usableH/usableW);
        // Prefer page breaks immediately before complete invoice cards/sections.
        // This prevents an invoice heading, its item table and its total from being
        // split across two PDF pages. If a single block is taller than one page,
        // fall back to a normal page-height slice so export can still complete.
        const scale = canvas.width / Math.max(1, paper.getBoundingClientRect().width);
        const safeNodes = [...paper.querySelectorAll('[data-pdf-keep], section[style*="page-break-inside:avoid"], .pdf-keep-together')];
        const safeCuts = safeNodes.flatMap(node => {
          const rect = node.getBoundingClientRect();
          return [Math.round(rect.top * scale), Math.round(rect.bottom * scale)];
        }).filter(v => v > 0 && v < canvas.height).sort((a,b)=>a-b);
        const cuts = []; let y = 0;
        while (y < canvas.height) {
          const target = Math.min(y + sliceH, canvas.height);
          if (target >= canvas.height) { cuts.push(canvas.height); break; }
          const minCut = y + Math.floor(sliceH * 0.48);
          const candidates = safeCuts.filter(v => v >= minCut && v <= target);
          let next = candidates.length ? candidates[candidates.length - 1] : target;
          if (next <= y) next = target;
          cuts.push(next); y = next;
        }
        y = 0;
        for (let page = 0; page < cuts.length; page++) {
          const end = cuts[page], h = end - y;
          const part=document.createElement('canvas'); part.width=canvas.width; part.height=h;
          part.getContext('2d').drawImage(canvas,0,y,canvas.width,h,0,0,canvas.width,h);
          if(page) pdf.addPage();
          const mmH=h*usableW/canvas.width;
          pdf.addImage(part.toDataURL('image/jpeg',0.94),'JPEG',margin,margin,usableW,mmH,undefined,'FAST');
          y=end;
        }
        pdf.save(filename+'.pdf');
      }
    } finally { stage.remove(); }
  },
  async print(title, inner) {
    const stage=this.shell(title,inner); const html=stage.innerHTML; stage.remove();
    const w=window.open('','_blank'); if(!w){ if(typeof UI!=='undefined') UI.toast('اسمح بفتح النوافذ المنبثقة للطباعة','error'); return; }
    w.document.open(); w.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${this.esc(title)}</title><style>@page{size:A4;margin:12mm}body{margin:0;font-family:Tahoma,Arial,sans-serif}table{width:100%;border-collapse:collapse}th,td{border:1px solid #d8dee8;padding:9px;text-align:right}th{background:#eef2f7;color:#132b46}*{box-sizing:border-box}</style></head><body>${html}<script>window.onload=()=>{setTimeout(()=>window.print(),400)};<\/script></body></html>`); w.document.close();
  },
  invoiceInner(sale) {
    const rows=(sale.items||[]).map((x,i)=>`<tr><td>${i+1}</td><td>${this.esc(x.name)}</td><td>${Number(x.quantity)||0}</td><td>${this.money(x.sellPrice)}</td><td>${this.money(x.lineTotal ?? ((Number(x.quantity)||0)*(Number(x.sellPrice)||0)))}</td></tr>`).join('');
    const rawStoreName=(typeof Auth!=='undefined' && Auth.profile && Auth.profile.storeName) ? String(Auth.profile.storeName).trim() : '';
    const storeName=/^anaqa\s*-?\s*dz$/i.test(rawStoreName) ? '' : rawStoreName;
    const date=sale.date ? new Date(sale.date).toLocaleString('ar-DZ') : '';
    const storeHeading=storeName ? `<div style="margin-bottom:12px;font-size:20px;font-weight:bold;color:#132b46">${this.esc(storeName)}</div>` : '';
    return `${storeHeading}<div style="display:flex;justify-content:space-between;gap:16px;margin:0 0 18px;color:#475467"><strong>رقم الفاتورة: ${this.esc(sale.invoiceNo||sale.id||'')}</strong><span>${this.esc(date)}</span></div><table><thead><tr><th>#</th><th>المنتج</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table><div style="margin-top:22px;padding:18px;background:#f1f5f9;border-right:5px solid #c49a42;font-size:22px;font-weight:bold">الإجمالي: ${this.money(sale.total)}</div>`;
  },
  async invoice(saleId, format='pdf') {
    try {
      const sale=(Sales.history||[]).find(x=>x.id===saleId);
      if(!sale) throw new Error('لم يتم العثور على الفاتورة. حدّث سجل المبيعات ثم حاول مجدداً.');
      const title=`فاتورة ${sale.invoiceNo||sale.id}`;
      const inner=this.invoiceInner(sale);
      if(format==='print') return this.print(title,inner);
      await this.capture(title,inner,format);
    } catch(e) { if(typeof UI!=='undefined') UI.toast(e.message||'تعذر تصدير الفاتورة','error'); else alert(e.message); }
  },
  async shareInvoice(saleId) {
    try {
      const sale=(Sales.history||[]).find(x=>x.id===saleId);
      if(!sale) throw new Error('لم يتم العثور على الفاتورة.');
      const rawStoreName=(typeof Auth!=='undefined' && Auth.profile && Auth.profile.storeName) ? String(Auth.profile.storeName).trim() : '';
      const storeName=/^anaqa\s*-?\s*dz$/i.test(rawStoreName) ? '' : rawStoreName;
      const lines=(sale.items||[]).map((x,i)=>`${i+1}. ${x.name} — ${x.quantity} × ${this.money(x.sellPrice)} = ${this.money(x.lineTotal ?? x.quantity*x.sellPrice)}`);
      const message=`${storeName ? storeName+'\n' : ''}رقم الفاتورة: ${sale.invoiceNo||sale.id}\n${sale.date ? new Date(sale.date).toLocaleString('ar-DZ') : ''}\n\n${lines.join('\n')}\n\nالإجمالي: ${this.money(sale.total)}`;
      if(navigator.share) await navigator.share({title:`فاتورة ${sale.invoiceNo||sale.id}`,text:message});
      else window.open('https://wa.me/?text='+encodeURIComponent(message),'_blank','noopener');
    } catch(e) { if(e && e.name==='AbortError') return; if(typeof UI!=='undefined') UI.toast(e.message||'تعذرت المشاركة','error'); else alert(e.message); }
  },
  reportInner() {
    const source=document.getElementById('report-results'); if(!source) throw new Error('أنشئ التقرير أولاً.');
    const clone=source.cloneNode(true); clone.querySelectorAll('.report-actions').forEach(x=>x.remove());
    clone.querySelectorAll('button').forEach(x=>x.remove());
    clone.querySelectorAll('*').forEach(x=>{x.style.maxWidth='100%';});
    return `<div style="font-size:15px">${clone.innerHTML}</div>`;
  },
  async report(format) {
    try { const inner=this.reportInner(); if(format==='print') return this.print('التقرير المالي',inner); await this.capture('التقرير المالي',inner,format); }
    catch(e){ if(typeof UI!=='undefined') UI.toast(e.message||'تعذر التصدير','error'); else alert(e.message); }
  },
  async cart(format) {
    try {
      if(typeof Sales === 'undefined' || !Sales.cart || !Sales.cart.length) throw new Error('السلة فارغة. أضف منتجات قبل التصدير.');
      const rows=Sales.cart.map((x,i)=>`<tr><td>${i+1}</td><td>${this.esc(x.name)}</td><td>${x.quantity}</td><td>${this.money(x.sellPrice)}</td><td>${this.money(x.quantity*x.sellPrice)}</td></tr>`).join('');
      const total=Sales.cart.reduce((s,x)=>s+x.quantity*x.sellPrice,0);
      const rawStoreName=(typeof Auth!=='undefined' && Auth.profile && Auth.profile.storeName) ? String(Auth.profile.storeName).trim() : '';
      const storeName=/^anaqa\s*-?\s*dz$/i.test(rawStoreName) ? '' : rawStoreName;
      const storeHeading=storeName ? `<div style="margin-bottom:12px;font-size:20px;font-weight:bold;color:#132b46">${this.esc(storeName)}</div>` : '';
      const inner=`${storeHeading}<table><thead><tr><th>#</th><th>المنتج</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table><div style="margin-top:22px;padding:18px;background:#f1f5f9;border-right:5px solid #c49a42;font-size:22px;font-weight:bold">الإجمالي: ${this.money(total)}</div>`;
      if(format==='print') return this.print('سلة البيع',inner); await this.capture('سلة البيع',inner,format);
    } catch(e){ if(typeof UI!=='undefined') UI.toast(e.message||'تعذر التصدير','error'); else alert(e.message); }
  },
  async shareCart() {
    try {
      if(typeof Sales === 'undefined' || !Sales.cart || !Sales.cart.length) throw new Error('السلة فارغة. أضف منتجات قبل المشاركة.');
      const rawStoreName=(typeof Auth!=='undefined' && Auth.profile && Auth.profile.storeName) ? String(Auth.profile.storeName).trim() : '';
      const storeName=/^anaqa\s*-?\s*dz$/i.test(rawStoreName) ? '' : rawStoreName;
      const lines=Sales.cart.map((x,i)=>`${i+1}. ${x.name} — ${x.quantity} × ${this.money(x.sellPrice)} = ${this.money(x.quantity*x.sellPrice)}`);
      const total=Sales.cart.reduce((sum,x)=>sum+x.quantity*x.sellPrice,0);
      const message=`${storeName ? storeName+'\n' : ''}${new Date().toLocaleString('ar-DZ')}\n\n${lines.join('\n')}\n\nالإجمالي: ${this.money(total)}`;
      if(navigator.share) await navigator.share({title:'سلة البيع',text:message});
      else window.open('https://wa.me/?text='+encodeURIComponent(message),'_blank','noopener');
    } catch(e) {
      if(e && e.name==='AbortError') return;
      if(typeof UI!=='undefined') UI.toast(e.message||'تعذرت المشاركة','error'); else alert(e.message);
    }
  }
};
