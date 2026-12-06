import { api } from '../api.js';
import { html, raw, icon, $, fmtNum, fmtMoney, fmtDate, table, pageHeader, can, modal, confirmDialog, toast, showError, formData, fieldErrors, busy, field, badge, debounce, invalidate } from '../ui.js';
import { reload } from '../app.js';
import { invoiceForm, paymentForm } from './purchases.js';

export async function render(view, { id }) {
  if (id) return detail(view, Number(id));
  view.innerHTML = String(html`${pageHeader('الموردون', 'بيانات الموردين وأرصدتهم المستحقة', can('suppliers.write') ? html`<button class="btn btn-primary" id="add">${icon('plus')} مورد جديد</button>` : '')}
    <div class="card"><div class="toolbar"><div class="search-input">${icon('search', 16)}<input type="search" id="q" placeholder="بحث بالاسم أو الهاتف أو الشخص المسؤول"></div></div><div id="list"></div></div>`);
  let rows = [];
  const load = async (q = '') => {
    rows = await api.get('/api/suppliers', { q });
    $('#list', view).innerHTML = String(table([
      { label: 'المورد', render: (s) => html`<a href="#/suppliers/${s.id}"><b>${s.name}</b></a>${s.contact_person ? html`<br><small class="muted">${s.contact_person}</small>` : ''}` },
      { label: 'الهاتف', render: (s) => (s.phone ? html`<a href="tel:${s.phone}" dir="ltr">${s.phone}</a>` : '—') },
      { label: 'البريد', render: (s) => (s.email ? html`<a href="mailto:${s.email}" dir="ltr">${s.email}</a>` : '—') },
      { label: 'المنتجات', cls: 'n', render: (s) => fmtNum(s.product_count) },
      { label: 'أوامر الشراء', cls: 'n', render: (s) => fmtNum(s.po_count) },
      { label: 'المستحق', cls: 'n', render: (s) => (s.balance_due > 0 ? html`<b style="color:var(--red)">${fmtMoney(s.balance_due)}</b>` : fmtMoney(0)) },
      { label: 'الحالة', render: (s) => (s.active ? badge('نشط', 'green') : badge('موقوف')) },
      { label: '', render: (s) => (can('suppliers.write') ? html`<div class="actions"><button class="icon-btn" data-edit="${s.id}">${icon('edit')}</button><button class="icon-btn danger" data-del="${s.id}">${icon('trash')}</button></div>` : '') },
    ], rows, { empty: 'لا يوجد موردون بعد' }));
  };
  $('#add', view)?.addEventListener('click', () => form(null));
  $('#q', view).addEventListener('input', debounce((e) => load(e.target.value.trim()).catch(showError)));
  view.addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]'); if (ed) form(rows.find((r) => r.id === Number(ed.dataset.edit)));
    const d = e.target.closest('[data-del]');
    if (d && await confirmDialog({ message: 'حذف هذا المورد؟ لا يمكن حذف مورد مرتبط بمنتجات أو فواتير.', danger: true, confirmText: 'حذف' })) {
      try { await api.del('/api/suppliers/' + d.dataset.del); toast('تم الحذف'); invalidate('suppliers'); load(); } catch (err) { showError(err); }
    }
  });
  await load();
}

function form(s) {
  const x = s || { active: 1 };
  const m = modal({
    title: s ? 'تعديل بيانات المورد' : 'مورد جديد',
    body: html`<form id="sf" novalidate><div class="form-grid">
      ${field('اسم المورد', html`<input name="name" value="${x.name ?? ''}" required maxlength="150">`, { required: true, cls: 'span-2' })}
      ${field('الشخص المسؤول', html`<input name="contact_person" value="${x.contact_person ?? ''}" maxlength="100">`)}
      ${field('الهاتف', html`<input name="phone" value="${x.phone ?? ''}" maxlength="30" dir="ltr" inputmode="tel">`)}
      ${field('البريد الإلكتروني', html`<input name="email" type="email" value="${x.email ?? ''}" maxlength="120" dir="ltr">`)}
      ${field('الرقم الضريبي', html`<input name="tax_no" value="${x.tax_no ?? ''}" maxlength="50" dir="ltr">`)}
      ${field('العنوان', html`<input name="address" value="${x.address ?? ''}" maxlength="300">`, { cls: 'span-2' })}
      ${field('ملاحظات', html`<textarea name="notes" maxlength="1000">${x.notes ?? ''}</textarea>`, { cls: 'span-2' })}
      <label class="check span-all"><input type="checkbox" name="active" ${x.active ? raw('checked') : ''}> مورد نشط</label>
    </div></form>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="save">حفظ</button>`,
  });
  const f = $('#sf', m.el);
  $('#save', m.el).addEventListener('click', () => busy($('#save', m.el), async () => {
    try {
      const d = formData(f);
      if (s) await api.put('/api/suppliers/' + s.id, d); else await api.post('/api/suppliers', d);
      m.close(); toast('تم الحفظ'); invalidate('suppliers'); reload();
    } catch (err) { fieldErrors(f, err); showError(err); }
  }));
}

async function detail(view, id) {
  const s = await api.get('/api/suppliers/' + id);
  const invoiced = s.invoices.reduce((a, i) => a + i.total, 0);
  view.innerHTML = String(html`${pageHeader(s.name, s.contact_person || '', html`
      <a class="btn btn-ghost" href="#/suppliers">رجوع</a>
      ${can('purchases.write') ? html`<button class="btn btn-ghost" id="inv">${icon('plus')} فاتورة واردة</button><a class="btn btn-primary" href="#/purchases/new">${icon('truck')} أمر شراء</a>` : ''}`)}
    <div class="stats">
      <div class="stat"><div class="stat-ico c-blue">${icon('layers', 22)}</div><div><div class="stat-label">إجمالي الفواتير</div><div class="stat-value">${fmtMoney(invoiced)}</div></div></div>
      <div class="stat"><div class="stat-ico c-green">${icon('money', 22)}</div><div><div class="stat-label">المدفوع</div><div class="stat-value">${fmtMoney(invoiced - s.balance_due)}</div></div></div>
      <div class="stat"><div class="stat-ico c-red">${icon('alert', 22)}</div><div><div class="stat-label">المستحق</div><div class="stat-value">${fmtMoney(s.balance_due)}</div></div></div>
    </div>
    <div class="card" style="margin-bottom:18px"><div class="card-body"><div class="kv">
      <div><span class="k">الهاتف</span><span class="v" dir="ltr">${s.phone || '—'}</span></div>
      <div><span class="k">البريد</span><span class="v" dir="ltr">${s.email || '—'}</span></div>
      <div><span class="k">الرقم الضريبي</span><span class="v">${s.tax_no || '—'}</span></div>
      <div><span class="k">العنوان</span><span class="v">${s.address || '—'}</span></div>
      <div><span class="k">ملاحظات</span><span class="v">${s.notes || '—'}</span></div>
    </div></div></div>
    <div class="grid grid-2">
      <div class="card"><div class="card-head"><h2>الفواتير</h2></div><div class="card-body flush">${table([
        { label: 'رقم الفاتورة', render: (i) => html`<span class="mono" dir="ltr">${i.invoice_no}</span>` },
        { label: 'التاريخ', render: (i) => fmtDate(i.invoice_date) },
        { label: 'الاستحقاق', render: (i) => fmtDate(i.due_date) },
        { label: 'الإجمالي', cls: 'n', render: (i) => fmtMoney(i.total) },
        { label: 'المتبقي', cls: 'n', render: (i) => html`<b>${fmtMoney(i.total - i.paid)}</b>` },
        { label: '', render: (i) => (i.total > i.paid && can('payments.write') ? html`<button class="btn btn-sm btn-soft" data-pay="${i.id}">دفعة</button>` : badge('مدفوعة', 'green')) },
      ], s.invoices, { empty: 'لا توجد فواتير', mobile: false })}</div></div>
      <div class="card"><div class="card-head"><h2>المدفوعات</h2></div><div class="card-body flush">${table([
        { label: 'التاريخ', render: (p) => fmtDate(p.paid_at) },
        { label: 'الفاتورة', render: (p) => html`<span class="mono" dir="ltr">${p.invoice_no || '—'}</span>` },
        { label: 'المبلغ', cls: 'n', render: (p) => fmtMoney(p.amount) },
        { label: 'المرجع', render: (p) => p.reference || '—' },
      ], s.payments, { empty: 'لا توجد مدفوعات', mobile: false })}</div></div>
    </div>
    <div class="card" style="margin-top:18px"><div class="card-head"><h2>أوامر الشراء الأخيرة</h2></div><div class="card-body flush">${table([
      { label: 'رقم الأمر', render: (o) => html`<a href="#/purchases/${o.id}" class="mono" dir="ltr">${o.po_no}</a>` },
      { label: 'التاريخ', render: (o) => fmtDate(o.order_date) }, { label: 'الإجمالي', cls: 'n', render: (o) => fmtMoney(o.total) }, { label: 'الحالة', render: (o) => ({ draft: 'مسودة', ordered: 'تم الطلب', partial: 'مستلم جزئياً', received: 'مستلم بالكامل', cancelled: 'ملغي' })[o.status] },
    ], s.orders, { empty: 'لا توجد أوامر شراء', mobile: false })}</div></div>`);
  $('#inv', view)?.addEventListener('click', () => invoiceForm({ supplier_id: s.id }));
  view.addEventListener('click', (e) => { const p = e.target.closest('[data-pay]'); if (p) paymentForm(s.invoices.find((i) => i.id === Number(p.dataset.pay))); });
}
