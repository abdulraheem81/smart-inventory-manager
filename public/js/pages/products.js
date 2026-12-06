import { api } from '../api.js';
import {
  html, raw, icon, $, $$, fmtNum, fmtMoney, fmtDateTime, table, pager, statusBadge, moveBadge, qtyCell, pageHeader, can, modal,
  confirmDialog, toast, showError, formData, fieldErrors, busy, field, opt, debounce, lookup, invalidate, activeWarehouses,
} from '../ui.js';
import { refreshBell, reload } from '../app.js';

const thumb = (p, cls = 'thumb') => (p.has_image
  ? html`<img class="${cls}" src="/api/products/${p.id}/image?v=${p.version}" alt="" loading="lazy">`
  : html`<span class="${cls}">${icon('box', cls === 'thumb' ? 18 : 34)}</span>`);

export async function render(view, { id, query }) {
  if (id === 'new') { await renderList(view, query); openForm(null, (p) => { location.hash = '#/products/' + p.id; }); return; }
  if (id) return renderDetail(view, Number(id));
  return renderList(view, query);
}

async function renderList(view, query) {
  const [cats, sups, whs] = await Promise.all([lookup('categories'), can('suppliers.read') ? lookup('suppliers') : [], lookup('warehouses')]);
  const st = { q: query.q || '', category_id: query.category_id || '', supplier_id: '', warehouse_id: '', status: query.status || '', sort: 'name', dir: 'asc', page: 1, limit: 25 };
  view.innerHTML = String(html`
    ${pageHeader('المنتجات', 'إدارة بيانات المنتجات والأرصدة', html`
      ${can('products.write') ? html`<button class="btn btn-ghost" id="cats-btn">${icon('tag')} التصنيفات</button><button class="btn btn-primary" id="add-btn">${icon('plus')} منتج جديد</button>` : ''}`)}
    <div class="card">
      <div class="toolbar">
        <div class="search-input">${icon('search', 16)}<input type="search" id="f-q" placeholder="بحث بالاسم أو SKU أو الباركود" value="${st.q}"></div>
        <select id="f-cat"><option value="">كل التصنيفات</option>${cats.map((c) => opt(c.id, c.name, st.category_id))}</select>
        ${sups.length ? html`<select id="f-sup"><option value="">كل الموردين</option>${sups.map((s) => opt(s.id, s.name))}</select>` : ''}
        <select id="f-wh"><option value="">كل المستودعات</option>${whs.map((w) => opt(w.id, w.name))}</select>
        <select id="f-status"><option value="">كل الحالات</option>${opt('ok', 'متوفر', st.status)}${opt('low', 'منخفض', st.status)}${opt('out', 'نافد', st.status)}${opt('inactive', 'موقوف', st.status)}</select>
        <select id="f-sort">${opt('name', 'ترتيب: الاسم')}${opt('sku', 'ترتيب: SKU')}${opt('qty', 'ترتيب: الكمية')}${can('reports.financial') ? opt('value', 'ترتيب: القيمة') : ''}${opt('updated', 'ترتيب: آخر تعديل')}</select>
        <button class="icon-btn" id="f-dir" title="عكس الترتيب">${icon('swap')}</button>
      </div>
      <div id="list"></div>
    </div>`);

  const load = async () => {
    const list = $('#list', view);
    list.style.opacity = '.55';
    try {
      const res = await api.get('/api/products', st);
      const fin = can('reports.financial');
      list.innerHTML = String(html`${table([
        { label: 'المنتج', render: (p) => html`<div class="prod-cell">${thumb(p)}<div><a href="#/products/${p.id}"><b>${p.name}</b></a><small>${p.sku}${p.barcode ? ' · ' + p.barcode : ''}</small></div></div>` },
        { label: 'التصنيف', render: (p) => p.category_name || html`<span class="muted">—</span>` },
        { label: 'الكمية', cls: 'n', render: (p) => html`<b>${fmtNum(p.qty)}</b> <small class="muted">${p.unit}</small>` },
        { label: 'الحد الأدنى', cls: 'n', render: (p) => fmtNum(p.min_stock) },
        { label: 'سعر البيع', cls: 'n', render: (p) => fmtMoney(p.sale_price) },
        ...(fin ? [{ label: 'القيمة', cls: 'n', render: (p) => fmtMoney(p.value) }] : []),
        { label: 'الموقع', render: (p) => p.storage_location || html`<span class="muted">—</span>` },
        { label: 'الحالة', render: (p) => statusBadge(p.status) },
        { label: '', render: (p) => html`<div class="actions">
          <a class="icon-btn" href="#/products/${p.id}" title="عرض">${icon('eye')}</a>
          ${can('products.write') ? html`<button class="icon-btn" data-edit="${p.id}" title="تعديل">${icon('edit')}</button>` : ''}
          ${can('products.delete') ? html`<button class="icon-btn danger" data-del="${p.id}" data-name="${p.name}" title="حذف">${icon('trash')}</button>` : ''}</div>` },
      ], res.rows, { empty: st.q || st.status || st.category_id ? 'لا توجد منتجات مطابقة للبحث' : 'لم تُضف أي منتجات بعد' })}${pager(res.total, res.page, res.limit)}`);
    } catch (e) { showError(e); } finally { list.style.opacity = ''; }
  };
  const set = (k, v) => { st[k] = v; st.page = 1; load(); };
  $('#f-q', view).addEventListener('input', debounce((e) => set('q', e.target.value.trim()), 300));
  $('#f-cat', view).addEventListener('change', (e) => set('category_id', e.target.value));
  $('#f-sup', view)?.addEventListener('change', (e) => set('supplier_id', e.target.value));
  $('#f-wh', view).addEventListener('change', (e) => set('warehouse_id', e.target.value));
  $('#f-status', view).addEventListener('change', (e) => set('status', e.target.value));
  $('#f-sort', view).addEventListener('change', (e) => set('sort', e.target.value));
  $('#f-dir', view).addEventListener('click', () => set('dir', st.dir === 'asc' ? 'desc' : 'asc'));
  $('#add-btn', view)?.addEventListener('click', () => openForm(null, load));
  $('#cats-btn', view)?.addEventListener('click', () => manageCategories(reload));
  view.addEventListener('click', async (e) => {
    const pg = e.target.closest('[data-page]'); if (pg) { st.page = Number(pg.dataset.page); load(); return; }
    const ed = e.target.closest('[data-edit]'); if (ed) { openForm(Number(ed.dataset.edit), load); return; }
    const del = e.target.closest('[data-del]'); if (del) deleteProduct(Number(del.dataset.del), del.dataset.name, load);
  });
  await load();
}

async function deleteProduct(id, name, after) {
  const ok = await confirmDialog({ title: 'حذف منتج', message: `هل تريد حذف المنتج "${name}"؟ إذا كان للمنتج حركات سابقة فسيتم أرشفته مع الاحتفاظ بسجله التاريخي.`, confirmText: 'حذف', danger: true });
  if (!ok) return;
  try {
    const r = await api.del('/api/products/' + id);
    toast(r.archived ? 'تمت أرشفة المنتج مع الاحتفاظ بسجل حركاته' : 'تم حذف المنتج');
    after(); refreshBell();
  } catch (e) { showError(e); }
}

/* ---------------- Create / edit form ---------------- */
export async function openForm(id, after) {
  const [cats, sups, whs] = await Promise.all([lookup('categories'), can('suppliers.read') ? lookup('suppliers') : [], activeWarehouses()]);
  let p = { unit: 'قطعة', active: 1, purchase_price: 0, sale_price: 0, min_stock: 0, reorder_qty: 0 };
  if (id) { try { p = await api.get('/api/products/' + id); } catch (e) { showError(e); return; } }
  let imageData = null; let removeImage = false;
  const m = modal({
    title: id ? `تعديل المنتج: ${p.name}` : 'إضافة منتج جديد', size: 'lg',
    body: html`<form id="pf" novalidate><div class="form-grid">
      ${field('اسم المنتج', html`<input name="name" value="${p.name ?? ''}" required maxlength="200">`, { required: true, cls: 'span-2' })}
      ${field('رمز SKU', html`<input name="sku" value="${p.sku ?? ''}" required maxlength="64" dir="ltr" placeholder="مثال: ELC-001">`, { required: true, hint: 'رمز فريد لا يتكرر' })}
      ${field('الباركود', html`<div class="row" style="flex-wrap:nowrap"><input name="barcode" value="${p.barcode ?? ''}" maxlength="64" dir="ltr" placeholder="امسح أو اكتب الباركود"><button type="button" class="btn btn-ghost btn-sm" id="gen-bc" title="توليد باركود داخلي">${icon('barcode')}</button></div>`)}
      ${field('التصنيف', html`<select name="category_id" data-num><option value="">— بدون —</option>${cats.map((c) => opt(c.id, c.name, p.category_id))}</select>`)}
      ${field('المورد', html`<select name="supplier_id" data-num><option value="">— بدون —</option>${sups.filter((s) => s.active || s.id === p.supplier_id).map((s) => opt(s.id, s.name, p.supplier_id))}</select>`)}
      ${field('وحدة القياس', html`<input name="unit" value="${p.unit ?? 'قطعة'}" maxlength="30" list="units"><datalist id="units"><option value="قطعة"><option value="علبة"><option value="كرتون"><option value="كجم"><option value="لتر"><option value="متر"><option value="حزمة"></datalist>`)}
      ${field('موقع التخزين', html`<input name="storage_location" value="${p.storage_location ?? ''}" maxlength="100" placeholder="مثال: ممر A - رف 3">`)}
      <div class="form-section">الأسعار والمخزون</div>
      ${field('سعر الشراء', html`<input type="number" name="purchase_price" value="${p.purchase_price}" min="0" step="0.01">`, { required: true })}
      ${field('سعر البيع', html`<input type="number" name="sale_price" value="${p.sale_price}" min="0" step="0.01">`, { required: true })}
      ${field('الحد الأدنى للمخزون', html`<input type="number" name="min_stock" value="${p.min_stock}" min="0" step="any">`, { hint: 'يظهر تنبيه عند الوصول لهذا الحد' })}
      ${field('كمية إعادة الطلب', html`<input type="number" name="reorder_qty" value="${p.reorder_qty}" min="0" step="any">`, { hint: 'الكمية المقترحة عند إعادة الطلب' })}
      ${id ? html`<div class="span-all callout info">${icon('alert')}<div>الكمية الحالية: <b>${fmtNum(p.qty)} ${p.unit}</b>. لا يمكن تعديل الرصيد من هنا — استخدم <a href="#/operations">عمليات المخزون</a> (إدخال / إخراج / تسوية) ليُسجل كل تغيير في سجل الحركات.</div></div>`
        : html`${field('الرصيد الافتتاحي', html`<input type="number" name="initial_qty" value="0" min="0" step="any">`, { hint: 'يُسجل كحركة "رصيد افتتاحي"' })}
               ${field('مستودع الرصيد الافتتاحي', html`<select name="initial_warehouse_id" data-num>${whs.map((w) => opt(w.id, w.name))}</select>`)}`}
      <div class="form-section">معلومات إضافية</div>
      ${field('صورة المنتج', html`<div class="img-edit">${p.has_image ? html`<img class="big-thumb" id="img-prev" src="/api/products/${p.id}/image?v=${p.version}" alt="">` : html`<span class="big-thumb" id="img-prev">${icon('upload', 24)}</span>`}
        <div class="stack" style="gap:6px"><input type="file" id="img-file" accept="image/png,image/jpeg,image/webp,image/gif">${p.has_image ? html`<button type="button" class="btn btn-sm btn-ghost" id="img-rm">إزالة الصورة</button>` : ''}<small class="hint">PNG / JPG / WEBP — حتى 2.5 ميغابايت</small></div></div>`, { cls: 'span-2' })}
      ${field('الوصف', html`<textarea name="description" maxlength="2000">${p.description ?? ''}</textarea>`, { cls: 'span-2' })}
      <label class="check span-all"><input type="checkbox" name="active" ${p.active ? raw('checked') : ''}> المنتج نشط (يمكن تحريكه وبيعه)</label>
    </div></form>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="save-p">${icon('check')} حفظ</button>`,
  });
  const f = $('#pf', m.el);
  $('#gen-bc', m.el).addEventListener('click', () => { f.barcode.value = '20' + String(Date.now()).slice(-10) + Math.floor(Math.random() * 10); });
  $('#img-file', m.el).addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 2.5 * 1024 * 1024) { toast('حجم الصورة كبير جداً', 'error'); e.target.value = ''; return; }
    imageData = await resizeImage(file);
    const prev = $('#img-prev', m.el);
    const img = document.createElement('img'); img.className = 'big-thumb'; img.id = 'img-prev'; img.src = imageData; prev.replaceWith(img);
  });
  $('#img-rm', m.el)?.addEventListener('click', (e) => { removeImage = true; e.target.remove(); $('#img-prev', m.el).replaceWith(Object.assign(document.createElement('span'), { className: 'big-thumb', id: 'img-prev', textContent: '—' })); });
  const submit = () => busy($('#save-p', m.el), async () => {
    const d = formData(f);
    if (id) { d.version = p.version; delete d.initial_qty; delete d.initial_warehouse_id; }
    try {
      const saved = id ? await api.put('/api/products/' + id, d) : await api.post('/api/products', d, { idempotent: true });
      if (imageData) await api.post(`/api/products/${saved.id}/image`, { data: imageData }).catch((e) => toast('تم حفظ المنتج لكن تعذر رفع الصورة: ' + e.message, 'error'));
      else if (removeImage) await api.del(`/api/products/${saved.id}/image`);
      m.close(); toast(id ? 'تم حفظ التعديلات' : 'تمت إضافة المنتج'); invalidate('categories');
      after?.(saved); refreshBell();
    } catch (err) { fieldErrors(f, err); showError(err); }
  });
  $('#save-p', m.el).addEventListener('click', submit);
  f.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
}

/** Downscale large photos client-side to keep the database small. */
function resizeImage(file, max = 800) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      if (file.type === 'image/gif') { resolve(reader.result); return; }
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        if (scale === 1 && file.size < 400 * 1024) { resolve(reader.result); return; }
        const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('ملف الصورة غير صالح'));
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ---------------- Categories ---------------- */
async function manageCategories(after) {
  const m = modal({ title: 'إدارة التصنيفات', size: 'md', body: html`<div id="cats"></div>` });
  const draw = async () => {
    const cats = await lookup('categories', true);
    m.setBody(html`<form id="cat-add" class="row" style="margin-bottom:14px;flex-wrap:nowrap"><input name="name" placeholder="اسم تصنيف جديد" maxlength="100" required><button class="btn btn-primary">${icon('plus')} إضافة</button></form>
      ${table([
        { label: 'التصنيف', render: (c) => html`<input value="${c.name}" data-cat="${c.id}" maxlength="100">` },
        { label: 'المنتجات', cls: 'n', render: (c) => fmtNum(c.product_count) },
        { label: '', render: (c) => html`<div class="actions"><button class="icon-btn" data-save-cat="${c.id}" title="حفظ">${icon('check')}</button>${can('products.delete') ? html`<button class="icon-btn danger" data-del-cat="${c.id}" title="حذف">${icon('trash')}</button>` : ''}</div>` },
      ], cats, { empty: 'لا توجد تصنيفات بعد', mobile: false })}`);
    $('#cat-add', m.el).addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.post('/api/categories', formData(e.target)); toast('تمت الإضافة'); draw(); } catch (err) { showError(err); }
    });
  };
  m.el.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-save-cat]');
    const d = e.target.closest('[data-del-cat]');
    try {
      if (s) { await api.put('/api/categories/' + s.dataset.saveCat, { name: $(`[data-cat="${s.dataset.saveCat}"]`, m.el).value }); toast('تم الحفظ'); draw(); }
      if (d && await confirmDialog({ message: 'حذف هذا التصنيف؟', danger: true, confirmText: 'حذف' })) { await api.del('/api/categories/' + d.dataset.delCat); toast('تم الحذف'); draw(); }
    } catch (err) { showError(err); }
  });
  const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); invalidate('categories'); after(); } });
  obs.observe($('#modals'), { childList: true });
  draw();
}

/* ---------------- Detail ---------------- */
async function renderDetail(view, id) {
  const p = await api.get('/api/products/' + id);
  const fin = can('reports.financial');
  view.innerHTML = String(html`
    ${pageHeader(p.name, html`<span dir="ltr">${p.sku}</span>${p.barcode ? html` · <span dir="ltr">${p.barcode}</span>` : ''}`, html`
      <a class="btn btn-ghost" href="#/products">رجوع</a>
      <a class="btn btn-ghost" href="#/movements?product_id=${p.id}">${icon('clock')} كل الحركات</a>
      ${can('stock.move') ? html`<a class="btn btn-soft" href="#/operations?product=${p.id}">${icon('swap')} حركة مخزون</a>` : ''}
      ${can('products.write') ? html`<button class="btn btn-primary" id="edit-p">${icon('edit')} تعديل</button>` : ''}`)}
    <div class="grid grid-main">
      <div class="card"><div class="card-body">
        <div class="product-hero">${thumb(p, 'big-thumb')}
          <dl class="kv" style="flex:1">
            <div><dt>الكمية الإجمالية</dt><dd style="font-size:20px">${fmtNum(p.qty)} ${p.unit}</dd></div>
            <div><dt>الحالة</dt><dd>${statusBadge(!p.active ? 'inactive' : p.qty <= 0 ? 'out' : p.min_stock > 0 && p.qty <= p.min_stock ? 'low' : 'ok')}</dd></div>
            <div><dt>التصنيف</dt><dd>${p.category_name || '—'}</dd></div>
            <div><dt>المورد</dt><dd>${p.supplier_name || '—'}</dd></div>
            <div><dt>سعر الشراء</dt><dd>${fmtMoney(p.purchase_price)}</dd></div>
            <div><dt>سعر البيع</dt><dd>${fmtMoney(p.sale_price)}</dd></div>
            ${fin ? html`<div><dt>متوسط التكلفة</dt><dd>${fmtMoney(p.avg_cost)}</dd></div><div><dt>قيمة المخزون</dt><dd>${fmtMoney(p.qty * (p.avg_cost || p.purchase_price))}</dd></div>` : ''}
            <div><dt>الحد الأدنى</dt><dd>${fmtNum(p.min_stock)}</dd></div>
            <div><dt>كمية إعادة الطلب</dt><dd>${fmtNum(p.reorder_qty)}</dd></div>
            <div><dt>موقع التخزين</dt><dd>${p.storage_location || '—'}</dd></div>
            <div><dt>آخر تعديل</dt><dd>${fmtDateTime(p.updated_at)}</dd></div>
          </dl></div>
        ${p.description ? html`<p class="muted" style="margin:0">${p.description}</p>` : ''}
      </div></div>
      <div class="card"><div class="card-head"><h2>الرصيد في كل مستودع</h2></div><div class="card-body flush">
        ${table([{ label: 'المستودع', render: (s) => html`<a href="#/warehouses/${s.warehouse_id}">${s.warehouse_name}</a>` }, { label: 'الكمية', cls: 'n', render: (s) => html`<b>${fmtNum(s.qty)}</b>` }], p.stock, { mobile: false })}
      </div></div>
    </div>
    <div class="card" style="margin-top:18px"><div class="card-head"><h2>آخر الحركات</h2></div><div class="card-body flush">
      ${table([
        { label: 'التاريخ', render: (r) => html`<span class="nowrap small">${fmtDateTime(r.created_at)}</span>` },
        { label: 'المرجع', render: (r) => html`<span class="mono" dir="ltr">${r.ref_no}</span>` },
        { label: 'النوع', render: (r) => moveBadge(r.type) },
        { label: 'المستودع', key: 'warehouse_name' },
        { label: 'الكمية', cls: 'n', render: (r) => qtyCell(r.qty_change) },
        { label: 'قبل → بعد', cls: 'n', render: (r) => `${fmtNum(r.qty_before)} → ${fmtNum(r.qty_after)}` },
        { label: 'السبب', key: 'reason' },
        { label: 'المستخدم', key: 'user_name' },
      ], p.recent_movements, { empty: 'لا توجد حركات لهذا المنتج' })}
    </div></div>`);
  $('#edit-p', view)?.addEventListener('click', () => openForm(id, reload));
}
