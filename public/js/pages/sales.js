import { api } from '../api.js';
import { html, icon, $, fmtNum, fmtMoney, fmtDateTime, table, pager, pageHeader, can, modal, toast, showError, busy, field, opt, debounce, badge, activeWarehouses, lookup, state, daysAgo } from '../ui.js';
import { linesEditor } from './lines.js';
import { refreshBell, reload } from '../app.js';

const SALE_STATUS = { completed: ['مكتملة', 'green'], partially_returned: ['مرتجع جزئي', 'amber'], returned: ['مرتجعة بالكامل', 'red'] };

export async function render(view, { id }) {
  if (id === 'new') return newSale(view);
  if (id) return detail(view, Number(id));
  const whs = await lookup('warehouses');
  const st = { q: '', warehouse_id: '', from: daysAgo(90), to: '', page: 1, limit: 25 };
  view.innerHTML = String(html`${pageHeader('المبيعات', 'تسجيل فواتير البيع وخصم الكميات من المخزون تلقائياً', can('sales.create') ? html`<a class="btn btn-primary" href="#/sales/new">${icon('plus')} فاتورة بيع جديدة</a>` : '')}
    <div class="card"><div class="toolbar">
      <div class="search-input">${icon('search', 16)}<input type="search" id="q" placeholder="رقم الفاتورة أو اسم العميل"></div>
      <select id="wh"><option value="">كل المستودعات</option>${whs.map((w) => opt(w.id, w.name))}</select>
      <label class="row small">من <input type="date" id="from" value="${st.from}"></label><label class="row small">إلى <input type="date" id="to"></label>
    </div><div id="list"></div></div>`);
  const load = async () => {
    try {
      const res = await api.get('/api/sales', st);
      $('#list', view).innerHTML = String(html`${table([
        { label: 'رقم الفاتورة', render: (s) => html`<a href="#/sales/${s.id}" class="mono" dir="ltr">${s.sale_no}</a>` },
        { label: 'التاريخ', render: (s) => html`<span class="small nowrap">${fmtDateTime(s.created_at)}</span>` },
        { label: 'العميل', render: (s) => s.customer_name || html`<span class="muted">نقدي</span>` },
        { label: 'المستودع', key: 'warehouse_name' },
        { label: 'الأصناف', cls: 'n', render: (s) => fmtNum(s.item_count) },
        { label: 'الإجمالي', cls: 'n', render: (s) => html`<b>${fmtMoney(s.total)}</b>` },
        { label: 'الحالة', render: (s) => badge(...SALE_STATUS[s.status]) },
        { label: 'البائع', key: 'user_name' },
      ], res.rows, { empty: 'لا توجد فواتير بيع' })}${pager(res.total, res.page, res.limit)}`);
    } catch (e) { showError(e); }
  };
  const set = (k, v) => { st[k] = v; st.page = 1; load(); };
  $('#q', view).addEventListener('input', debounce((e) => set('q', e.target.value.trim())));
  $('#wh', view).addEventListener('change', (e) => set('warehouse_id', e.target.value));
  $('#from', view).addEventListener('change', (e) => set('from', e.target.value));
  $('#to', view).addEventListener('change', (e) => set('to', e.target.value));
  view.addEventListener('click', (e) => { const pg = e.target.closest('[data-page]'); if (pg) { st.page = Number(pg.dataset.page); load(); } });
  await load();
}

async function newSale(view) {
  const whs = await activeWarehouses();
  view.innerHTML = String(html`${pageHeader('فاتورة بيع جديدة', 'ابحث عن المنتج أو امسح الباركود لإضافته', html`<a class="btn btn-ghost" href="#/sales">رجوع</a>`)}
    <div class="card"><div class="card-body"><form id="sf" novalidate>
      <div class="form-grid cols-3">
        ${field('المستودع', html`<select name="warehouse_id" data-num>${whs.map((w) => opt(w.id, w.name))}</select>`, { required: true })}
        ${field('اسم العميل', html`<input name="customer_name" maxlength="150" placeholder="اختياري — عميل نقدي">`)}
        ${field('ملاحظات', html`<input name="notes" maxlength="1000">`)}
      </div>
      <h3 style="margin:20px 0 10px">الأصناف</h3><div id="lines"></div>
      <div class="totals-box">
        <div><span class="muted">المجموع</span><b id="sub">0</b></div>
        <div><span class="muted">الخصم</span><input type="number" name="discount" value="0" min="0" step="0.01" style="max-width:140px"></div>
        <div class="grand"><span>الإجمالي</span><span id="grand">0</span></div>
      </div>
      <div class="form-actions"><button class="btn btn-primary btn-lg" id="save">${icon('check')} حفظ الفاتورة وخصم المخزون</button></div>
    </form></div></div>`);
  const f = $('#sf', view);
  const calc = () => {
    const sub = ed.lines.reduce((a, l) => a + (l.qty || 0) * (l.unit_price || 0), 0);
    $('#sub', view).textContent = fmtMoney(sub);
    $('#grand', view).textContent = fmtMoney(Math.max(0, sub - (Number(f.discount.value) || 0)));
  };
  const ed = linesEditor($('#lines', view), {
    showStock: true, warehouseId: () => Number(f.warehouse_id.value), onChange: () => calc(),
    fields: [{ key: 'qty', label: 'الكمية', default: () => 1 }, { key: 'unit_price', label: 'سعر الوحدة', step: '0.01', default: (p) => p.sale_price }],
    lineTotal: (l) => (l.qty || 0) * (l.unit_price || 0),
  });
  f.discount.addEventListener('input', calc);
  f.warehouse_id.addEventListener('change', () => { if (ed.lines.length) toast('تأكد من توفر الكميات في المستودع المختار', 'error'); });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#save', view), async () => {
      if (!ed.lines.length) { toast('أضف صنفاً واحداً على الأقل', 'error'); return; }
      const short = ed.lines.find((l) => (l.qty || 0) > l.product.qty);
      if (short) { toast(`الكمية المطلوبة من "${short.product.name}" أكبر من المتوفر (${fmtNum(short.product.qty)})`, 'error'); return; }
      try {
        const sale = await api.post('/api/sales', {
          warehouse_id: Number(f.warehouse_id.value), customer_name: f.customer_name.value, notes: f.notes.value, discount: Number(f.discount.value) || 0,
          items: ed.items((l) => ({ product_id: l.product.id, qty: l.qty, unit_price: l.unit_price })),
        }, { idempotent: true });
        toast(`تم حفظ الفاتورة ${sale.sale_no}`); refreshBell();
        location.hash = '#/sales/' + sale.id;
      } catch (err) { showError(err); }
    });
  });
  ed.focus();
}

async function detail(view, id) {
  const s = await api.get('/api/sales/' + id);
  const fin = can('reports.financial');
  view.innerHTML = String(html`${pageHeader(html`فاتورة بيع <span class="mono" dir="ltr">${s.sale_no}</span>`, fmtDateTime(s.created_at), html`
      <a class="btn btn-ghost" href="#/sales">رجوع</a>
      <button class="btn btn-ghost" id="print">${icon('printer')} طباعة / PDF</button>
      ${can('sales.return') && s.status !== 'returned' ? html`<button class="btn btn-soft" id="ret">${icon('return')} تسجيل مرتجع</button>` : ''}`)}
    <div class="card" id="invoice"><div class="card-body">
      <div class="kv" style="margin-bottom:18px">
        <div><span class="k">المنشأة</span><span class="v">${state.settings.company_name || ''}</span></div>
        <div><span class="k">العميل</span><span class="v">${s.customer_name || 'عميل نقدي'}</span></div>
        <div><span class="k">المستودع</span><span class="v">${s.warehouse_name}</span></div>
        <div><span class="k">البائع</span><span class="v">${s.user_name}</span></div>
        <div><span class="k">الحالة</span><span class="v">${badge(...SALE_STATUS[s.status])}</span></div>
      </div>
      ${table([
        { label: 'المنتج', render: (i) => html`<a href="#/products/${i.product_id}">${i.product_name}</a><br><small class="muted" dir="ltr">${i.sku}</small>` },
        { label: 'الكمية', cls: 'n', render: (i) => `${fmtNum(i.qty)} ${i.unit}` },
        { label: 'المرتجع', cls: 'n', render: (i) => (i.returned_qty ? html`<span class="badge badge-amber">${fmtNum(i.returned_qty)}</span>` : '—') },
        { label: 'سعر الوحدة', cls: 'n', render: (i) => fmtMoney(i.unit_price) },
        ...(fin ? [{ label: 'التكلفة', cls: 'n', render: (i) => fmtMoney(i.unit_cost) }] : []),
        { label: 'الإجمالي', cls: 'n', render: (i) => html`<b>${fmtMoney(i.qty * i.unit_price)}</b>` },
      ], s.items, { mobile: false })}
      <div class="totals-box">
        <div><span class="muted">المجموع</span><b>${fmtMoney(s.subtotal)}</b></div>
        <div><span class="muted">الخصم</span><b>${fmtMoney(s.discount)}</b></div>
        <div class="grand"><span>الإجمالي</span><span>${fmtMoney(s.total)}</span></div>
        ${fin ? html`<div class="small"><span class="muted">الربح التقديري</span><span>${fmtMoney(s.total - s.cost_total)}</span></div>` : ''}
      </div>
      ${s.notes ? html`<p class="muted">ملاحظات: ${s.notes}</p>` : ''}
    </div></div>`);
  $('#print', view).addEventListener('click', () => window.print());
  $('#ret', view)?.addEventListener('click', () => returnDialog(s));
}

function returnDialog(s) {
  const open = s.items.filter((i) => i.qty - i.returned_qty > 0);
  const m = modal({
    title: `مرتجع على الفاتورة ${s.sale_no}`, size: 'lg',
    body: html`<form id="rf" novalidate>
      ${table([
        { label: 'المنتج', key: 'product_name' },
        { label: 'المباع', cls: 'n', render: (i) => fmtNum(i.qty) },
        { label: 'المتاح للإرجاع', cls: 'n', render: (i) => fmtNum(i.qty - i.returned_qty) },
        { label: 'كمية الإرجاع', render: (i) => html`<input type="number" min="0" max="${i.qty - i.returned_qty}" step="any" value="0" data-item="${i.id}" style="max-width:120px">` },
      ], open, { mobile: false })}
      <div style="margin-top:14px">${field('سبب الإرجاع', html`<input name="reason" required maxlength="500" list="rr"><datalist id="rr"><option value="عيب مصنعي"><option value="عدم مطابقة الطلب"><option value="رغبة العميل"></datalist>`, { required: true })}</div>
    </form>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="do-ret">تسجيل المرتجع وإعادة الكميات للمخزون</button>`,
  });
  $('#do-ret', m.el).addEventListener('click', () => busy($('#do-ret', m.el), async () => {
    const items = [...m.el.querySelectorAll('[data-item]')].map((i) => ({ sale_item_id: Number(i.dataset.item), qty: Number(i.value) })).filter((i) => i.qty > 0);
    const reason = m.el.querySelector('[name=reason]').value.trim();
    if (!items.length) { toast('أدخل كمية إرجاع لصنف واحد على الأقل', 'error'); return; }
    if (!reason) { toast('سبب الإرجاع مطلوب', 'error'); return; }
    try {
      const r = await api.post(`/api/sales/${s.id}/return`, { reason, items }, { idempotent: true });
      m.close(); toast(`تم تسجيل المرتجع ${r.ref_no}`); refreshBell(); reload();
    } catch (err) { showError(err); }
  }));
}
