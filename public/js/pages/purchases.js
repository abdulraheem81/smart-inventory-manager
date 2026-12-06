import { api } from '../api.js';
import { html, icon, $, $$, fmtNum, fmtMoney, fmtDate, fmtDateTime, table, pager, pageHeader, can, modal, confirmDialog, toast, showError, busy, field, opt, debounce, badge, activeWarehouses, lookup, today, formData, fieldErrors } from '../ui.js';
import { linesEditor } from './lines.js';
import { refreshBell, reload } from '../app.js';

const PO_STATUS = { draft: ['مسودة', 'gray'], ordered: ['تم الطلب', 'blue'], partial: ['مستلم جزئياً', 'amber'], received: ['مستلم بالكامل', 'green'], cancelled: ['ملغي', 'red'] };
const INV_STATUS = { unpaid: ['غير مدفوعة', 'red'], partial: ['مدفوعة جزئياً', 'amber'], paid: ['مدفوعة', 'green'], overdue: ['متأخرة', 'red'] };
const METHODS = { cash: 'نقداً', bank: 'تحويل بنكي', cheque: 'شيك', card: 'بطاقة', other: 'أخرى' };

export async function render(view, { id, sub, query }) {
  if (id === 'new') return poForm(view, null);
  if (id && sub === 'edit') return poForm(view, Number(id));
  if (id) return poDetail(view, Number(id));
  const tab = query.tab || 'orders';
  view.innerHTML = String(html`${pageHeader('المشتريات', 'أوامر الشراء والاستلام وفواتير الموردين والمدفوعات', html`
      ${can('purchases.write') ? html`<button class="btn btn-ghost" id="new-inv">${icon('plus')} فاتورة مورد</button><a class="btn btn-primary" href="#/purchases/new">${icon('plus')} أمر شراء جديد</a>` : ''}`)}
    <div class="tabs">
      <a class="tab ${tab === 'orders' ? 'active' : ''}" href="#/purchases">${icon('truck', 16)} أوامر الشراء</a>
      <a class="tab ${tab === 'invoices' ? 'active' : ''}" href="#/purchases?tab=invoices">${icon('layers', 16)} فواتير الموردين</a>
      <a class="tab ${tab === 'payments' ? 'active' : ''}" href="#/purchases?tab=payments">${icon('money', 16)} المدفوعات</a>
    </div><div id="tab"></div>`);
  $('#new-inv', view)?.addEventListener('click', () => invoiceForm({}));
  const el = $('#tab', view);
  if (tab === 'invoices') return invoicesTab(el, query);
  if (tab === 'payments') return paymentsTab(el);
  return ordersTab(el);
}

async function ordersTab(el) {
  const sups = await lookup('suppliers');
  const st = { q: '', status: '', supplier_id: '', page: 1, limit: 25 };
  el.innerHTML = String(html`<div class="card"><div class="toolbar">
    <div class="search-input">${icon('search', 16)}<input type="search" id="q" placeholder="رقم الأمر أو المورد"></div>
    <select id="status"><option value="">كل الحالات</option>${Object.entries(PO_STATUS).map(([k, v]) => opt(k, v[0]))}</select>
    <select id="sup"><option value="">كل الموردين</option>${sups.map((s) => opt(s.id, s.name))}</select>
  </div><div id="list"></div></div>`);
  const load = async () => {
    try {
      const res = await api.get('/api/purchase-orders', st);
      $('#list', el).innerHTML = String(html`${table([
        { label: 'رقم الأمر', render: (p) => html`<a href="#/purchases/${p.id}" class="mono" dir="ltr">${p.po_no}</a>` },
        { label: 'التاريخ', render: (p) => fmtDate(p.order_date) },
        { label: 'المورد', key: 'supplier_name' },
        { label: 'المستودع', key: 'warehouse_name' },
        { label: 'الأصناف', cls: 'n', render: (p) => fmtNum(p.item_count) },
        { label: 'القيمة', cls: 'n', render: (p) => fmtMoney(p.total) },
        { label: 'المستلم', cls: 'n', render: (p) => fmtMoney(p.received_value) },
        { label: 'التوريد المتوقع', render: (p) => fmtDate(p.expected_date) },
        { label: 'الحالة', render: (p) => badge(...PO_STATUS[p.status]) },
      ], res.rows, { empty: 'لا توجد أوامر شراء' })}${pager(res.total, res.page, res.limit)}`);
    } catch (e) { showError(e); }
  };
  const set = (k, v) => { st[k] = v; st.page = 1; load(); };
  $('#q', el).addEventListener('input', debounce((e) => set('q', e.target.value.trim())));
  $('#status', el).addEventListener('change', (e) => set('status', e.target.value));
  $('#sup', el).addEventListener('change', (e) => set('supplier_id', e.target.value));
  el.addEventListener('click', (e) => { const pg = e.target.closest('[data-page]'); if (pg) { st.page = Number(pg.dataset.page); load(); } });
  await load();
}

async function invoicesTab(el, query) {
  const sups = await lookup('suppliers');
  const st = { status: query.status || '', supplier_id: '', q: '' };
  el.innerHTML = String(html`<div class="card"><div class="toolbar">
    <div class="search-input">${icon('search', 16)}<input type="search" id="q" placeholder="رقم الفاتورة أو المورد"></div>
    <select id="status"><option value="">كل الحالات</option>${Object.entries(INV_STATUS).map(([k, v]) => opt(k, v[0], st.status))}</select>
    <select id="sup"><option value="">كل الموردين</option>${sups.map((s) => opt(s.id, s.name))}</select>
  </div><div id="list"></div></div>`);
  const load = async () => {
    const rows = await api.get('/api/invoices', st);
    const tot = (k) => rows.reduce((a, r) => a + r[k], 0);
    $('#list', el).innerHTML = String(table([
      { label: 'رقم الفاتورة', render: (i) => html`<span class="mono" dir="ltr">${i.invoice_no}</span>` },
      { label: 'المورد', render: (i) => html`<a href="#/suppliers/${i.supplier_id}">${i.supplier_name}</a>` },
      { label: 'أمر الشراء', render: (i) => (i.po_id ? html`<a href="#/purchases/${i.po_id}" class="mono" dir="ltr">${i.po_no}</a>` : '—') },
      { label: 'التاريخ', render: (i) => fmtDate(i.invoice_date) },
      { label: 'الاستحقاق', render: (i) => fmtDate(i.due_date) },
      { label: 'الإجمالي', cls: 'n', render: (i) => fmtMoney(i.total) },
      { label: 'المدفوع', cls: 'n', render: (i) => fmtMoney(i.paid) },
      { label: 'المتبقي', cls: 'n', render: (i) => html`<b>${fmtMoney(i.balance)}</b>` },
      { label: 'الحالة', render: (i) => badge(...INV_STATUS[i.status]) },
      { label: '', render: (i) => html`<div class="actions">${i.balance > 0 && can('payments.write') ? html`<button class="btn btn-sm btn-soft" data-pay="${i.id}">تسجيل دفعة</button>` : ''}${!i.paid && can('purchases.write') ? html`<button class="icon-btn danger" data-del-inv="${i.id}">${icon('trash')}</button>` : ''}</div>` },
    ], rows, { empty: 'لا توجد فواتير', foot: rows.length ? html`<tr><td colspan="5">الإجمالي (${rows.length})</td><td class="n">${fmtMoney(tot('total'))}</td><td class="n">${fmtMoney(tot('paid'))}</td><td class="n">${fmtMoney(tot('balance'))}</td><td colspan="2"></td></tr>` : '' }));
    el._rows = rows;
  };
  const set = (k, v) => { st[k] = v; load().catch(showError); };
  $('#q', el).addEventListener('input', debounce((e) => set('q', e.target.value.trim())));
  $('#status', el).addEventListener('change', (e) => set('status', e.target.value));
  $('#sup', el).addEventListener('change', (e) => set('supplier_id', e.target.value));
  el.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-pay]'); if (p) paymentForm(el._rows.find((r) => r.id === Number(p.dataset.pay)));
    const d = e.target.closest('[data-del-inv]');
    if (d && await confirmDialog({ message: 'حذف هذه الفاتورة؟', danger: true, confirmText: 'حذف' })) { try { await api.del('/api/invoices/' + d.dataset.delInv); toast('تم الحذف'); load(); } catch (err) { showError(err); } }
  });
  await load();
}

async function paymentsTab(el) {
  const rows = await api.get('/api/payments');
  el.innerHTML = String(html`<div class="card">${table([
    { label: 'التاريخ', render: (p) => fmtDate(p.paid_at) },
    { label: 'المورد', render: (p) => html`<a href="#/suppliers/${p.supplier_id}">${p.supplier_name}</a>` },
    { label: 'الفاتورة', render: (p) => html`<span class="mono" dir="ltr">${p.invoice_no || '—'}</span>` },
    { label: 'المبلغ', cls: 'n', render: (p) => html`<b>${fmtMoney(p.amount)}</b>` },
    { label: 'الطريقة', render: (p) => METHODS[p.method] || p.method },
    { label: 'المرجع', render: (p) => p.reference || '—' },
    { label: 'المستخدم', key: 'user_name' },
  ], rows, { empty: 'لا توجد مدفوعات مسجلة' })}</div>`);
}

export async function invoiceForm(pre, after) {
  const [sups, pos] = await Promise.all([lookup('suppliers'), api.get('/api/purchase-orders', { limit: 200 })]);
  const m = modal({
    title: 'تسجيل فاتورة مورد واردة',
    body: html`<form id="if" novalidate><div class="form-grid">
      ${field('المورد', html`<select name="supplier_id" data-num required><option value="">— اختر —</option>${sups.map((s) => opt(s.id, s.name, pre.supplier_id))}</select>`, { required: true })}
      ${field('رقم فاتورة المورد', html`<input name="invoice_no" required maxlength="60" dir="ltr">`, { required: true })}
      ${field('أمر الشراء المرتبط', html`<select name="po_id" data-num><option value="">— بدون —</option>${pos.rows.filter((p) => p.status !== 'cancelled').map((p) => opt(p.id, `${p.po_no} — ${p.supplier_name}`, pre.po_id))}</select>`, { cls: 'span-2' })}
      ${field('تاريخ الفاتورة', html`<input type="date" name="invoice_date" value="${today()}" required>`, { required: true })}
      ${field('تاريخ الاستحقاق', html`<input type="date" name="due_date">`)}
      ${field('إجمالي الفاتورة', html`<input type="number" name="total" min="0" step="0.01" value="${pre.total ?? ''}" required>`, { required: true })}
      ${field('ملاحظات', html`<input name="notes" maxlength="1000">`)}
    </div></form>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="save">حفظ الفاتورة</button>`,
  });
  const f = $('#if', m.el);
  $('#save', m.el).addEventListener('click', () => busy($('#save', m.el), async () => {
    try { await api.post('/api/invoices', formData(f), { idempotent: true }); m.close(); toast('تم تسجيل الفاتورة'); after ? after() : reload(); refreshBell(); } catch (err) { fieldErrors(f, err); showError(err); }
  }));
}

export function paymentForm(inv, after) {
  const m = modal({
    title: `تسجيل دفعة — فاتورة ${inv.invoice_no}`, size: 'md',
    body: html`<div class="callout info">${icon('money')}<div>إجمالي الفاتورة ${fmtMoney(inv.total)} — المدفوع ${fmtMoney(inv.paid)} — <b>المتبقي ${fmtMoney(inv.total - inv.paid)}</b></div></div>
      <form id="pf" novalidate><div class="form-grid">
      ${field('المبلغ', html`<input type="number" name="amount" min="0.01" step="0.01" max="${(inv.total - inv.paid).toFixed(2)}" value="${(inv.total - inv.paid).toFixed(2)}" required>`, { required: true })}
      ${field('تاريخ الدفع', html`<input type="date" name="paid_at" value="${today()}" required>`, { required: true })}
      ${field('طريقة الدفع', html`<select name="method">${Object.entries(METHODS).map(([k, v]) => opt(k, v))}</select>`)}
      ${field('رقم المرجع', html`<input name="reference" maxlength="100" placeholder="رقم الحوالة / الشيك">`)}
      ${field('ملاحظات', html`<input name="notes" maxlength="500">`, { cls: 'span-2' })}
    </div></form>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="save">تسجيل الدفعة</button>`,
  });
  const f = $('#pf', m.el);
  $('#save', m.el).addEventListener('click', () => busy($('#save', m.el), async () => {
    try { await api.post('/api/payments', { ...formData(f), invoice_id: inv.id }, { idempotent: true }); m.close(); toast('تم تسجيل الدفعة'); after ? after() : reload(); refreshBell(); } catch (err) { fieldErrors(f, err); showError(err); }
  }));
}

async function poForm(view, id) {
  const [sups, whs] = await Promise.all([lookup('suppliers'), activeWarehouses()]);
  let po = { order_date: today(), status: 'ordered', items: [] };
  if (id) po = await api.get('/api/purchase-orders/' + id);
  view.innerHTML = String(html`${pageHeader(id ? `تعديل أمر الشراء ${po.po_no}` : 'أمر شراء جديد', 'لا يؤثر أمر الشراء على المخزون إلا عند تسجيل الاستلام', html`<a class="btn btn-ghost" href="#/purchases${id ? '/' + id : ''}">رجوع</a>`)}
    <div class="card"><div class="card-body"><form id="pof" novalidate>
      <div class="form-grid cols-3">
        ${field('المورد', html`<select name="supplier_id" data-num required><option value="">— اختر المورد —</option>${sups.filter((s) => s.active).map((s) => opt(s.id, s.name, po.supplier_id))}</select>`, { required: true })}
        ${field('مستودع الاستلام', html`<select name="warehouse_id" data-num>${whs.map((w) => opt(w.id, w.name, po.warehouse_id))}</select>`, { required: true })}
        ${field('الحالة', html`<select name="status">${opt('ordered', 'تم الطلب (مرسل للمورد)', po.status)}${opt('draft', 'مسودة', po.status)}</select>`)}
        ${field('تاريخ الطلب', html`<input type="date" name="order_date" value="${po.order_date}" required>`, { required: true })}
        ${field('تاريخ التوريد المتوقع', html`<input type="date" name="expected_date" value="${po.expected_date ?? ''}">`)}
        ${field('ملاحظات', html`<input name="notes" value="${po.notes ?? ''}" maxlength="1000">`)}
      </div>
      <h3 style="margin:20px 0 10px">الأصناف المطلوبة</h3><div id="lines"></div>
      <div class="totals-box"><div class="grand"><span>إجمالي الأمر</span><span id="tot">0</span></div></div>
      <div class="form-actions"><button class="btn btn-primary" id="save">${icon('check')} حفظ أمر الشراء</button></div>
    </form></div></div>`);
  const f = $('#pof', view);
  const calc = () => { $('#tot', view).textContent = fmtMoney(ed.lines.reduce((a, l) => a + (l.qty_ordered || 0) * (l.unit_cost || 0), 0)); };
  const ed = linesEditor($('#lines', view), {
    showStock: true, onChange: () => calc(),
    fields: [{ key: 'qty_ordered', label: 'الكمية', default: (p) => Math.max(1, p.reorder_qty || 1) }, { key: 'unit_cost', label: 'سعر الوحدة', step: '0.01', default: (p) => p.purchase_price }],
    lineTotal: (l) => (l.qty_ordered || 0) * (l.unit_cost || 0),
  });
  for (const it of po.items) { ed.lines.push({ product: { id: it.product_id, name: it.product_name, sku: it.sku, qty: '—' }, qty_ordered: it.qty_ordered, unit_cost: it.unit_cost }); }
  ed.redraw();
  // prefill from reorder suggestions (#/purchases/new?reorder=1)
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  if (!id && q.get('reorder')) {
    try {
      const a = await api.get('/api/alerts');
      const supId = q.get('supplier_id');
      for (const r of a.reorder.filter((x) => !supId || String(x.supplier_id) === supId)) ed.lines.push({ product: { id: r.id, name: r.name, sku: r.sku, qty: r.qty }, qty_ordered: r.suggested_qty, unit_cost: r.unit_cost });
      if (supId) f.supplier_id.value = supId;
      ed.redraw();
    } catch { /* */ }
  }
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#save', view), async () => {
      const d = formData(f);
      if (!d.supplier_id) { toast('اختر المورد', 'error'); return; }
      if (!ed.lines.length) { toast('أضف صنفاً واحداً على الأقل', 'error'); return; }
      d.items = ed.items((l) => ({ product_id: l.product.id, qty_ordered: l.qty_ordered, unit_cost: l.unit_cost }));
      try {
        const saved = id ? await api.put('/api/purchase-orders/' + id, d) : await api.post('/api/purchase-orders', d, { idempotent: true });
        toast('تم حفظ أمر الشراء ' + saved.po_no); location.hash = '#/purchases/' + saved.id;
      } catch (err) { fieldErrors(f, err); showError(err); }
    });
  });
}

async function poDetail(view, id) {
  const po = await api.get('/api/purchase-orders/' + id);
  const open = ['draft', 'ordered', 'partial'].includes(po.status);
  const editable = ['draft', 'ordered'].includes(po.status) && po.items.every((i) => !i.qty_received);
  const invoiced = po.invoices.reduce((a, i) => a + i.total, 0);
  view.innerHTML = String(html`${pageHeader(html`أمر شراء <span class="mono" dir="ltr">${po.po_no}</span>`, html`${badge(...PO_STATUS[po.status])} · ${po.supplier_name}`, html`
      <a class="btn btn-ghost" href="#/purchases">رجوع</a>
      <button class="btn btn-ghost" id="print">${icon('printer')} طباعة</button>
      ${editable && can('purchases.write') ? html`<a class="btn btn-ghost" href="#/purchases/${po.id}/edit">${icon('edit')} تعديل</a>` : ''}
      ${po.status === 'draft' && can('purchases.write') ? html`<button class="btn btn-soft" data-status="ordered">اعتماد وإرسال</button>` : ''}
      ${editable && can('purchases.write') ? html`<button class="btn btn-ghost" data-status="cancelled">إلغاء الأمر</button>` : ''}
      ${can('purchases.write') && po.status !== 'cancelled' ? html`<button class="btn btn-ghost" id="inv">${icon('plus')} فاتورة</button>` : ''}
      ${open && can('purchases.receive') ? html`<button class="btn btn-primary" id="recv">${icon('receive')} استلام البضاعة</button>` : ''}`)}
    <div class="card"><div class="card-body">
      <div class="kv" style="margin-bottom:16px">
        <div><span class="k">المورد</span><span class="v"><a href="#/suppliers/${po.supplier_id}">${po.supplier_name}</a></span></div>
        <div><span class="k">مستودع الاستلام</span><span class="v">${po.warehouse_name}</span></div>
        <div><span class="k">تاريخ الطلب</span><span class="v">${fmtDate(po.order_date)}</span></div>
        <div><span class="k">التوريد المتوقع</span><span class="v">${fmtDate(po.expected_date)}</span></div>
        <div><span class="k">الإجمالي</span><span class="v">${fmtMoney(po.total)}</span></div>
        <div><span class="k">المفوتر</span><span class="v">${fmtMoney(invoiced)}</span></div>
        <div><span class="k">أنشأه</span><span class="v">${po.user_name}</span></div>
      </div>
      ${table([
        { label: 'المنتج', render: (i) => html`<a href="#/products/${i.product_id}">${i.product_name}</a><br><small class="muted" dir="ltr">${i.sku}</small>` },
        { label: 'المطلوب', cls: 'n', render: (i) => fmtNum(i.qty_ordered) },
        { label: 'المستلم', cls: 'n', render: (i) => html`<b>${fmtNum(i.qty_received)}</b>` },
        { label: 'المتبقي', cls: 'n', render: (i) => fmtNum(i.qty_ordered - i.qty_received) },
        { label: 'سعر الوحدة', cls: 'n', render: (i) => fmtMoney(i.unit_cost) },
        { label: 'الإجمالي', cls: 'n', render: (i) => fmtMoney(i.qty_ordered * i.unit_cost) },
      ], po.items, { mobile: false })}
      ${po.notes ? html`<p class="muted">ملاحظات: ${po.notes}</p>` : ''}
    </div></div>
    <div class="grid grid-2" style="margin-top:18px">
      <div class="card"><div class="card-head"><h2>سجل الاستلام</h2></div><div class="card-body flush">${table([
        { label: 'التاريخ', render: (r) => html`<span class="small">${fmtDateTime(r.created_at)}</span>` },
        { label: 'المرجع', render: (r) => html`<span class="mono" dir="ltr">${r.ref_no}</span>` },
        { label: 'المنتج', key: 'product_name' }, { label: 'الكمية', cls: 'n', render: (r) => fmtNum(r.qty_change) }, { label: 'المستلم', key: 'user_name' },
      ], po.receipts, { empty: 'لم يتم استلام أي كمية بعد', mobile: false })}</div></div>
      <div class="card"><div class="card-head"><h2>فواتير المورد</h2></div><div class="card-body flush">${table([
        { label: 'رقم الفاتورة', render: (i) => html`<span class="mono" dir="ltr">${i.invoice_no}</span>` },
        { label: 'التاريخ', render: (i) => fmtDate(i.invoice_date) },
        { label: 'الإجمالي', cls: 'n', render: (i) => fmtMoney(i.total) }, { label: 'المدفوع', cls: 'n', render: (i) => fmtMoney(i.paid) },
        { label: '', render: (i) => (i.total > i.paid && can('payments.write') ? html`<button class="btn btn-sm btn-soft" data-pay="${i.id}">دفعة</button>` : badge('مدفوعة', 'green')) },
      ], po.invoices, { empty: 'لا توجد فواتير', mobile: false })}</div></div>
    </div>`);
  $('#print', view).addEventListener('click', () => window.print());
  $('#inv', view)?.addEventListener('click', () => invoiceForm({ supplier_id: po.supplier_id, po_id: po.id, total: Math.max(0, po.total - invoiced) || '' }));
  $('#recv', view)?.addEventListener('click', () => receiveDialog(po));
  view.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-status]');
    if (s) {
      const cancel = s.dataset.status === 'cancelled';
      if (cancel && !await confirmDialog({ message: 'إلغاء أمر الشراء نهائياً؟', danger: true, confirmText: 'إلغاء الأمر' })) return;
      try { await api.post(`/api/purchase-orders/${po.id}/status`, { status: s.dataset.status }); toast('تم تحديث الحالة'); reload(); } catch (err) { showError(err); }
    }
    const p = e.target.closest('[data-pay]'); if (p) paymentForm(po.invoices.find((i) => i.id === Number(p.dataset.pay)));
  });
}

function receiveDialog(po) {
  const lines = po.items.filter((i) => i.qty_ordered - i.qty_received > 0);
  const m = modal({
    title: `استلام بضاعة — ${po.po_no}`, size: 'lg',
    body: html`<p class="muted" style="margin-top:0">ستُضاف الكميات المستلمة إلى مستودع <b>${po.warehouse_name}</b> وتُسجل كحركة "استلام مشتريات".</p>
      ${table([
        { label: 'المنتج', key: 'product_name' },
        { label: 'المتبقي', cls: 'n', render: (i) => fmtNum(i.qty_ordered - i.qty_received) },
        { label: 'الكمية المستلمة الآن', render: (i) => html`<input type="number" min="0" max="${i.qty_ordered - i.qty_received}" step="any" value="${i.qty_ordered - i.qty_received}" data-line="${i.id}" style="max-width:140px">` },
      ], lines, { mobile: false })}
      <div class="row" style="margin-top:12px"><button type="button" class="btn btn-sm btn-ghost" id="zero">تصفير الكل</button><span class="spacer"></span>
        <label class="check small"><input type="checkbox" id="upd-cost" checked> تحديث سعر شراء المنتجات بسعر هذا الأمر</label></div>
      <div style="margin-top:12px">${field('ملاحظات الاستلام', html`<input id="rnotes" maxlength="500" placeholder="مثال: رقم بوليصة الشحن">`)}</div>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="do">${icon('check')} تأكيد الاستلام</button>`,
  });
  $('#zero', m.el).addEventListener('click', () => $$('[data-line]', m.el).forEach((i) => { i.value = 0; }));
  $('#do', m.el).addEventListener('click', () => busy($('#do', m.el), async () => {
    const items = $$('[data-line]', m.el).map((i) => ({ po_item_id: Number(i.dataset.line), qty: Number(i.value) || 0 })).filter((x) => x.qty > 0);
    if (!items.length) { toast('أدخل كمية مستلمة واحدة على الأقل', 'error'); return; }
    try {
      const r = await api.post(`/api/purchase-orders/${po.id}/receive`, { items, notes: $('#rnotes', m.el).value, update_cost: $('#upd-cost', m.el).checked }, { idempotent: true });
      m.close(); toast(`تم الاستلام — المرجع ${r.ref_no}`); refreshBell(); reload();
    } catch (err) { showError(err); }
  }));
}
