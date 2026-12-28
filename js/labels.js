/* منشئ ملصقات الباركود */
const Labels = {
  items: [],
  async open() {
    try { this.items = await Database.getProducts(); }
    catch (e) { return UI.toast(Auth.mapError(e), 'error'); }
    document.getElementById('labels-modal')?.remove();
    const m = document.createElement('div');
    m.id = 'labels-modal'; m.className = 'modal open';
    m.innerHTML = `<div class="modal-content">
      <div class="modal-header"><h3>ملصقات الباركود</h3><button class="modal-close" aria-label="إغلاق">×</button></div>
      <div class="form-group"><label>المقاس</label><select id="lb-size">
        <option value="50x30">طابعة حرارية 50×30 مم</option><option value="40x25">طابعة حرارية 40×25 مم</option>
        <option value="a4">ورقة A4 (24 ملصقاً)</option></select></div>
      <p><label><input type="checkbox" id="lb-price" checked> إظهار سعر البيع</label></p>
      <div class="form-group"><input type="search" id="lb-search" placeholder="ابحث عن منتج"></div>
      <p class="muted">اكتب عدد الملصقات أمام كل منتج</p><div id="lb-list" style="max-height:35vh;overflow:auto"></div>
      <button class="btn btn-primary btn-block" id="lb-pdf">تنزيل PDF</button></div>`;
    document.body.appendChild(m);
    m.querySelector('.modal-close').onclick = () => m.remove();
    const list = m.querySelector('#lb-list');
    this.items.forEach(p => {
      const row = document.createElement('div'); row.className = 'list-item';
      row.style.cssText = 'align-items:center;gap:8px';
      const name = document.createElement('span'); name.textContent = p.name; row.append(name);
      if (p.barcode) {
        const n = Object.assign(document.createElement('input'), { type: 'number', min: 0, max: 500, value: 0 });
        n.style.width = '72px'; n.dataset.id = p.id; row.append(n);
      } else if (Auth.role !== 'worker') {
        const b = Object.assign(document.createElement('button'), { className: 'btn btn-outline btn-sm', textContent: 'توليد باركود' });
        b.onclick = () => this.generate(p); row.append(b);
      } else row.append('بلا باركود');
      list.append(row);
    });
    m.querySelector('#lb-search').oninput = e => [...list.children].forEach(r =>
      r.style.display = r.textContent.toLowerCase().includes(e.target.value.toLowerCase()) ? '' : 'none');
    m.querySelector('#lb-pdf').onclick = () => this.pdf();
  },
  async generate(p) {
    try {
      const code = '2' + String(Date.now()).slice(-11);
      await Database.col('products').doc(p.id).update({ barcode: code });
      Database.invalidateCache('products|');
      await this.open();
    } catch (e) { UI.toast(Auth.mapError(e), 'error'); }
  },
  draw(p, w, h, price) {
    const c = document.createElement('canvas'); c.width = w * 12; c.height = h * 12;
    const x = c.getContext('2d'), W = c.width, H = c.height;
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#000'; x.textAlign = 'center'; x.direction = 'rtl';
    x.font = `bold ${H * .13}px Tahoma, sans-serif`; x.fillText(p.name, W / 2, H * .17, W * .92);
    const bar = document.createElement('canvas');
    JsBarcode(bar, p.barcode, { format: 'CODE128', width: 3, height: 100, fontSize: 24, margin: 10 });
    const k = Math.min(W * .94 / bar.width, H * (price ? .58 : .72) / bar.height);
    x.imageSmoothingEnabled = false;
    x.drawImage(bar, (W - bar.width * k) / 2, H * .22, bar.width * k, bar.height * k);
    if (price) { x.font = `bold ${H * .14}px Tahoma, sans-serif`; x.fillText(UI.money(p.sellPrice), W / 2, H * .94, W * .92); }
    return c.toDataURL('image/png');
  },
  pdf() {
    if (typeof JsBarcode !== 'function' || !window.jspdf) return UI.toast('تحقق من الاتصال بالإنترنت', 'error');
    const size = document.getElementById('lb-size').value, price = document.getElementById('lb-price').checked;
    const queue = [];
    document.querySelectorAll('#lb-list input[data-id]').forEach(i => {
      const p = this.items.find(q => q.id === i.dataset.id);
      for (let n = 0; n < Math.min(500, parseInt(i.value) || 0); n++) queue.push(p);
    });
    if (!queue.length) return UI.toast('حدد عدد الملصقات أولاً', 'error');
    const a4 = size === 'a4', [w, h] = a4 ? [70, 37] : size.split('x').map(Number);
    try {
      const doc = new window.jspdf.jsPDF({ unit: 'mm', format: a4 ? 'a4' : [w, h], orientation: a4 ? 'p' : 'l' });
      const cache = {};
      queue.forEach((p, i) => {
        if (i && (!a4 || i % 24 === 0)) doc.addPage();
        const img = cache[p.id] ||= this.draw(p, w, h, price);
        doc.addImage(img, 'PNG', a4 ? (i % 3) * 70 : 0, a4 ? Math.floor((i % 24) / 3) * 37 : 0, w, h, p.id, 'FAST');
      });
      doc.save('StockPro-labels.pdf');
    } catch (e) { UI.toast('تعذر إنشاء الملصق: قد يحتوي الباركود على أحرف غير مدعومة', 'error'); }
  }
};
