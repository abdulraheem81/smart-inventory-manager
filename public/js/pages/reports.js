import { api, download } from '../api.js';
import { html, icon, $, fmtDateTime, pageHeader, opt, lookup, can, daysAgo, today, showError, MOVE_LABELS } from '../ui.js';
import { reportTable } from '../report-render.js';

const REPORTS = [
  { key: 'inventory', title: 'تقرير المخزون الحالي', desc: 'أرصدة جميع المنتجات وحالتها وقيمتها', icon: 'box', color: 'blue', filters: ['warehouse_id', 'category_id', 'status'] },
  { key: 'movements', title: 'تقرير حركة المنتجات', desc: 'كل عمليات الإدخال والإخراج خلال فترة', icon: 'swap', color: 'teal', filters: ['from', 'to', 'type', 'warehouse_id'] },
  { key: 'purchases', title: 'تقرير المشتريات', desc: 'أوامر الشراء والاستلام والفواتير والمستحقات', icon: 'truck', color: 'indigo', filters: ['from', 'to', 'supplier_id'], fin: true, defDays: 90 },
  { key: 'sales', title: 'تقرير المبيعات وأثرها على المخزون', desc: 'الكميات المباعة والإيرادات والأرباح والرصيد المتبقي', icon: 'cart', color: 'orange', filters: ['from', 'to', 'warehouse_id'] },
  { key: 'stagnant', title: 'تقرير المنتجات الراكدة', desc: 'منتجات لها رصيد ولم تتحرك لفترة طويلة', icon: 'clock', color: 'pink', filters: ['days', 'warehouse_id'] },
  { key: 'valuation', title: 'تقرير قيمة المخزون', desc: 'القيمة بالتكلفة وبسعر البيع حسب التصنيف أو المستودع', icon: 'money', color: 'green', filters: ['group'], fin: true },
  { key: 'supplier_balances', title: 'أرصدة الموردين المستحقة', desc: 'المستحق والمتأخر لكل مورد', icon: 'users', color: 'red', filters: [], fin: true },
];

export async function render(view, { id, query }) {
  const visible = REPORTS.filter((r) => !r.fin || can('reports.financial'));
  if (!id) {
    view.innerHTML = String(html`${pageHeader('التقارير', 'جميع التقارير قابلة للتصدير إلى Excel و PDF')}
      <div class="stats" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">${visible.map((r) => html`<a class="stat" href="#/reports/${r.key}">
        <div class="stat-ico c-${r.color}">${icon(r.icon, 22)}</div><div><div style="font-weight:700">${r.title}</div><div class="stat-label">${r.desc}</div></div></a>`)}</div>`);
    return;
  }
  const def = REPORTS.find((r) => r.key === id);
  if (!def) throw new Error('تقرير غير معروف');
  const [whs, cats, sups] = await Promise.all([lookup('warehouses'), lookup('categories'), def.filters.includes('supplier_id') ? lookup('suppliers') : []]);
  const st = { from: query.from || daysAgo(def.defDays || 30), to: query.to || today(), warehouse_id: '', category_id: '', status: '', type: '', supplier_id: '', days: '', group: 'category' };
  const F = {
    from: html`<label class="row small">من <input type="date" data-f="from" value="${st.from}"></label>`,
    to: html`<label class="row small">إلى <input type="date" data-f="to" value="${st.to}"></label>`,
    warehouse_id: html`<select data-f="warehouse_id"><option value="">كل المستودعات</option>${whs.map((w) => opt(w.id, w.name))}</select>`,
    category_id: html`<select data-f="category_id"><option value="">كل التصنيفات</option>${cats.map((c) => opt(c.id, c.name))}</select>`,
    supplier_id: html`<select data-f="supplier_id"><option value="">كل الموردين</option>${sups.map((s) => opt(s.id, s.name))}</select>`,
    status: html`<select data-f="status"><option value="">كل الحالات</option>${opt('ok', 'متوفر')}${opt('low', 'منخفض')}${opt('out', 'نافد')}${opt('inactive', 'موقوف')}</select>`,
    type: html`<select data-f="type"><option value="">كل أنواع الحركات</option>${Object.entries(MOVE_LABELS).map(([k, v]) => opt(k, v))}</select>`,
    days: html`<label class="row small">ركود أكثر من <input type="number" data-f="days" min="1" placeholder="90" style="width:90px"> يوم</label>`,
    group: html`<select data-f="group">${opt('category', 'حسب التصنيف')}${opt('warehouse', 'حسب المستودع')}</select>`,
  };
  view.innerHTML = String(html`${pageHeader(def.title, def.desc, html`
      <a class="btn btn-ghost" href="#/reports">كل التقارير</a>
      <button class="btn btn-ghost" id="xlsx">${icon('download')} تصدير Excel</button>
      <button class="btn btn-primary" id="pdf">${icon('printer')} تصدير PDF</button>`)}
    <div class="card">
      ${def.filters.length ? html`<div class="toolbar">${def.filters.map((f) => F[f])}<button class="btn btn-soft btn-sm" id="run">${icon('refresh')} تحديث</button></div>` : ''}
      <div id="meta" class="report-meta"></div><div id="out"></div>
    </div>`);
  const params = () => Object.fromEntries(Object.entries(st).filter(([k, v]) => v !== '' && (def.filters.includes(k))));
  const qs = () => new URLSearchParams(params()).toString();
  const load = async () => {
    const out = $('#out', view); out.style.opacity = '.5';
    try {
      const rep = await api.get('/api/reports/' + id, params());
      $('#meta', view).innerHTML = String(html`<span>${rep.company}</span>${rep.subtitle ? html`<span>${rep.subtitle}</span>` : ''}<span>عدد السجلات: ${rep.rows.length}</span><span>أُنشئ: ${fmtDateTime(rep.generated_at)}</span>`);
      out.innerHTML = String(reportTable(rep));
    } catch (e) { showError(e); } finally { out.style.opacity = ''; }
  };
  view.addEventListener('change', (e) => { const f = e.target.closest('[data-f]'); if (f) { st[f.dataset.f] = f.value; load(); } });
  $('#run', view)?.addEventListener('click', load);
  $('#xlsx', view).addEventListener('click', () => download(`/api/reports/${id}?format=xlsx&${qs()}`));
  $('#pdf', view).addEventListener('click', () => window.open(`/print.html?report=${id}&${qs()}`, '_blank'));
  await load();
}
