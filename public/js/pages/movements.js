import { api, download } from '../api.js';
import { html, icon, $, fmtNum, fmtDateTime, table, pager, moveBadge, qtyCell, pageHeader, opt, debounce, lookup, showError, MOVE_LABELS, daysAgo, today } from '../ui.js';

export async function render(view, { query }) {
  const [whs, users] = await Promise.all([lookup('warehouses'), api.get('/api/users/options')]);
  const st = { q: query.q || '', type: query.type || '', warehouse_id: query.warehouse_id || '', user_id: '', product_id: query.product_id || '', from: query.product_id || query.q || query.warehouse_id ? '' : daysAgo(30), to: '', page: 1, limit: 50 };
  let productName = '';
  if (st.product_id) { try { productName = (await api.get('/api/products/' + st.product_id)).name; } catch { /* */ } }
  view.innerHTML = String(html`${pageHeader('سجل حركات المخزون', 'سجل غير قابل للتعديل لكل عملية أثرت على الرصيد', html`
      <button class="btn btn-ghost" id="xlsx">${icon('download')} Excel</button>
      <button class="btn btn-ghost" id="pdf">${icon('printer')} PDF</button>`)}
    <div class="card">
      <div class="toolbar">
        <div class="search-input">${icon('search', 16)}<input type="search" id="f-q" placeholder="المرجع، المنتج، السبب…" value="${st.q}"></div>
        <select id="f-type"><option value="">كل الأنواع</option>${Object.entries(MOVE_LABELS).map(([k, v]) => opt(k, v, st.type))}</select>
        <select id="f-wh"><option value="">كل المستودعات</option>${whs.map((w) => opt(w.id, w.name, st.warehouse_id))}</select>
        <select id="f-user"><option value="">كل المستخدمين</option>${users.map((u) => opt(u.id, u.full_name))}</select>
        <label class="row small">من <input type="date" id="f-from" value="${st.from}"></label>
        <label class="row small">إلى <input type="date" id="f-to" value="${st.to}"></label>
        ${productName ? html`<span class="badge badge-blue">المنتج: ${productName} <a href="#/movements">✕</a></span>` : ''}
      </div>
      <div id="list"></div>
    </div>`);
  const load = async () => {
    const list = $('#list', view);
    try {
      const res = await api.get('/api/movements', st);
      list.innerHTML = String(html`${table([
        { label: 'التاريخ والوقت', render: (r) => html`<span class="nowrap small">${fmtDateTime(r.created_at)}</span>` },
        { label: 'المرجع', render: (r) => html`<span class="mono" dir="ltr">${r.ref_no}</span>` },
        { label: 'النوع', render: (r) => moveBadge(r.type) },
        { label: 'المنتج', render: (r) => html`<a href="#/products/${r.product_id}">${r.product_name}</a><br><small class="muted" dir="ltr">${r.sku}</small>` },
        { label: 'المستودع', render: (r) => html`${r.warehouse_name}${r.counterpart_warehouse_name ? html`<br><small class="muted">${r.type === 'TRANSFER_OUT' ? 'إلى' : 'من'}: ${r.counterpart_warehouse_name}</small>` : ''}` },
        { label: 'الكمية', cls: 'n', render: (r) => qtyCell(r.qty_change) },
        { label: 'قبل', cls: 'n', render: (r) => fmtNum(r.qty_before) },
        { label: 'بعد', cls: 'n', render: (r) => html`<b>${fmtNum(r.qty_after)}</b>` },
        { label: 'السبب', render: (r) => html`<span class="small">${r.reason}</span>` },
        { label: 'المستخدم', key: 'user_name' },
      ], res.rows, { empty: 'لا توجد حركات مطابقة' })}${pager(res.total, res.page, res.limit)}`);
    } catch (e) { showError(e); }
  };
  const set = (k, v) => { st[k] = v; st.page = 1; load(); };
  $('#f-q', view).addEventListener('input', debounce((e) => set('q', e.target.value.trim())));
  for (const [id, k] of [['#f-type', 'type'], ['#f-wh', 'warehouse_id'], ['#f-user', 'user_id'], ['#f-from', 'from'], ['#f-to', 'to']]) $(id, view).addEventListener('change', (e) => set(k, e.target.value));
  view.addEventListener('click', (e) => { const pg = e.target.closest('[data-page]'); if (pg) { st.page = Number(pg.dataset.page); load(); } });
  const params = () => new URLSearchParams(Object.entries({ ...st, from: st.from || '2000-01-01', to: st.to || today() }).filter(([k, v]) => v && !['page', 'limit'].includes(k))).toString();
  $('#xlsx', view).addEventListener('click', () => download('/api/reports/movements?format=xlsx&' + params()));
  $('#pdf', view).addEventListener('click', () => window.open('/print.html?report=movements&' + params(), '_blank'));
  await load();
}
