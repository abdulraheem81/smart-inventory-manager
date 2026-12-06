import { api, download } from '../api.js';
import { html, raw, icon, $, fmtNum, fmtMoney, table, pageHeader, can, modal, confirmDialog, toast, showError, formData, fieldErrors, busy, field, badge, debounce, invalidate } from '../ui.js';
import { reload } from '../app.js';

export async function render(view, { id }) {
  if (id) return detail(view, Number(id));
  const whs = await api.get('/api/warehouses');
  const fin = can('reports.financial');
  view.innerHTML = String(html`${pageHeader('المستودعات', 'إدارة المستودعات ومواقعها وأرصدتها', html`
      ${can('stock.transfer') ? html`<a class="btn btn-ghost" href="#/operations?type=TRANSFER">${icon('swap')} نقل بين المستودعات</a>` : ''}
      ${can('warehouses.write') ? html`<button class="btn btn-primary" id="add">${icon('plus')} مستودع جديد</button>` : ''}`)}
    <div class="wh-cards">${whs.map((w) => html`<div class="card wh-card">
      <div class="row"><h3>${icon('building')} <a href="#/warehouses/${w.id}">${w.name}</a></h3><span class="spacer"></span>${w.active ? badge('نشط', 'green') : badge('موقوف', 'gray')}</div>
      <div class="muted small"><span class="mono" dir="ltr">${w.code}</span>${w.location ? html` · ${w.location}` : ''}</div>
      <div class="kv"><div><span class="k">أصناف</span><span class="v">${fmtNum(w.product_count)}</span></div>
        <div><span class="k">الوحدات</span><span class="v">${fmtNum(w.total_qty)}</span></div>
        ${fin ? html`<div><span class="k">القيمة</span><span class="v">${fmtMoney(w.total_value)}</span></div>` : ''}</div>
      <div class="row" style="margin-top:12px"><a class="btn btn-sm btn-soft" href="#/warehouses/${w.id}">عرض الأرصدة</a><span class="spacer"></span>
        ${can('warehouses.write') ? html`<button class="icon-btn" data-edit="${w.id}" title="تعديل">${icon('edit')}</button><button class="icon-btn danger" data-del="${w.id}" title="حذف">${icon('trash')}</button>` : ''}</div>
    </div>`)}</div>`);
  $('#add', view)?.addEventListener('click', () => form(null));
  view.addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]'); if (ed) form(whs.find((w) => w.id === Number(ed.dataset.edit)));
    const del = e.target.closest('[data-del]');
    if (del && await confirmDialog({ title: 'حذف مستودع', message: 'لا يمكن حذف مستودع له حركات؛ يمكنك إيقافه بدلاً من ذلك. متابعة الحذف؟', danger: true, confirmText: 'حذف' })) {
      try { await api.del('/api/warehouses/' + del.dataset.del); toast('تم حذف المستودع'); invalidate('warehouses'); reload(); } catch (err) { showError(err); }
    }
  });
}

function form(w) {
  const x = w || { active: 1 };
  const m = modal({
    title: w ? 'تعديل مستودع' : 'مستودع جديد',
    body: html`<form id="wf" novalidate><div class="form-grid">
      ${field('رمز المستودع', html`<input name="code" value="${x.code ?? ''}" required maxlength="20" dir="ltr" placeholder="WH-01">`, { required: true })}
      ${field('اسم المستودع', html`<input name="name" value="${x.name ?? ''}" required maxlength="100">`, { required: true })}
      ${field('الموقع (المدينة / المنطقة)', html`<input name="location" value="${x.location ?? ''}" maxlength="200">`, { cls: 'span-2' })}
      ${field('العنوان التفصيلي', html`<input name="address" value="${x.address ?? ''}" maxlength="300">`, { cls: 'span-2' })}
      ${field('المسؤول', html`<input name="manager" value="${x.manager ?? ''}" maxlength="100">`)}
      ${field('الهاتف', html`<input name="phone" value="${x.phone ?? ''}" maxlength="30" dir="ltr">`)}
      <label class="check span-all"><input type="checkbox" name="active" ${x.active ? raw('checked') : ''}> مستودع نشط</label>
    </div></form>`,
    footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="save">حفظ</button>`,
  });
  const f = $('#wf', m.el);
  $('#save', m.el).addEventListener('click', () => busy($('#save', m.el), async () => {
    try {
      const d = formData(f);
      if (w) await api.put('/api/warehouses/' + w.id, d); else await api.post('/api/warehouses', d);
      m.close(); toast('تم الحفظ'); invalidate('warehouses'); reload();
    } catch (err) { fieldErrors(f, err); showError(err); }
  }));
}

async function detail(view, id) {
  const whs = await api.get('/api/warehouses');
  const w = whs.find((x) => x.id === id);
  if (!w) throw new Error('المستودع غير موجود');
  const fin = can('reports.financial');
  view.innerHTML = String(html`${pageHeader(w.name, html`<span class="mono" dir="ltr">${w.code}</span>${w.location ? ' · ' + w.location : ''}${w.manager ? ' · المسؤول: ' + w.manager : ''}`, html`
      <a class="btn btn-ghost" href="#/warehouses">رجوع</a>
      <button class="btn btn-ghost" id="xlsx">${icon('download')} Excel</button>
      <a class="btn btn-ghost" href="#/movements" id="mv">${icon('clock')} الحركات</a>`)}
    <div class="stats">
      <div class="stat"><div class="stat-ico c-blue">${icon('box', 22)}</div><div><div class="stat-label">أصناف لها رصيد</div><div class="stat-value">${fmtNum(w.product_count)}</div></div></div>
      <div class="stat"><div class="stat-ico c-teal">${icon('layers', 22)}</div><div><div class="stat-label">إجمالي الوحدات</div><div class="stat-value">${fmtNum(w.total_qty)}</div></div></div>
      ${fin ? html`<div class="stat"><div class="stat-ico c-green">${icon('money', 22)}</div><div><div class="stat-label">قيمة المخزون</div><div class="stat-value">${fmtMoney(w.total_value)}</div></div></div>` : ''}
    </div>
    <div class="card"><div class="toolbar"><div class="search-input">${icon('search', 16)}<input type="search" id="q" placeholder="بحث في أصناف المستودع"></div></div><div id="list"></div></div>`);
  const load = async (q = '') => {
    const rows = await api.get(`/api/warehouses/${id}/stock`, { q });
    $('#list', view).innerHTML = String(table([
      { label: 'SKU', render: (r) => html`<span class="mono" dir="ltr">${r.sku}</span>` },
      { label: 'المنتج', render: (r) => html`<a href="#/products/${r.id}">${r.name}</a>` },
      { label: 'الكمية', cls: 'n', render: (r) => html`<b>${fmtNum(r.qty)}</b> <small class="muted">${r.unit}</small>` },
      ...(fin ? [{ label: 'القيمة', cls: 'n', render: (r) => fmtMoney(r.value) }] : []),
    ], rows, { empty: 'لا توجد أرصدة في هذا المستودع' }));
  };
  $('#q', view).addEventListener('input', debounce((e) => load(e.target.value.trim()).catch(showError)));
  $('#xlsx', view).addEventListener('click', () => download(`/api/reports/inventory?format=xlsx&warehouse_id=${id}`));
  $('#mv', view).href = `#/movements?warehouse_id=${id}`;
  await load();
}
