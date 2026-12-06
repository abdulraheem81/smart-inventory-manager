import { api } from '../api.js';
import { html, icon, fmtNum, fmtMoney, fmtDateTime, table, barChart, hbarChart, donut, moveBadge, qtyCell, pageHeader, can } from '../ui.js';

export async function render(view) {
  const d = await api.get('/api/dashboard');
  const t = d.totals;
  const stat = (label, value, ico, color, href) => html`<a class="stat" href="${href || '#/dashboard'}"><div class="stat-ico c-${color}">${icon(ico, 22)}</div><div><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div></a>`;
  const labels = d.flow.map((x) => x.d.slice(5).replace('-', '/'));
  const a = d.alerts;
  view.innerHTML = String(html`
    ${pageHeader('لوحة التحكم', 'نظرة عامة على حالة المخزون والحركة', html`
      ${can('sales.create') ? html`<a class="btn btn-soft" href="#/sales/new">${icon('cart')} بيع جديد</a>` : ''}
      ${can('stock.move') ? html`<a class="btn btn-primary" href="#/operations">${icon('swap')} حركة مخزون</a>` : ''}`)}
    <div class="stats">
      ${stat('إجمالي المنتجات', fmtNum(t.total), 'box', 'blue', '#/products')}
      ${d.can_financial ? stat('إجمالي قيمة المخزون', fmtMoney(t.value), 'money', 'teal', '#/reports/valuation') : stat('إجمالي الوحدات', fmtNum(t.units), 'layers', 'teal', '#/reports/inventory')}
      ${stat('منتجات متوفرة', fmtNum(t.available), 'check', 'green', '#/products?status=ok')}
      ${stat('منخفضة المخزون', fmtNum(t.low), 'alert', 'amber', '#/products?status=low')}
      ${stat('نافدة', fmtNum(t.out_of_stock), 'x', 'red', '#/products?status=out')}
      ${stat('تحتاج إعادة طلب', fmtNum(a.reorder), 'refresh', 'indigo', '#/alerts')}
      ${stat('منتجات راكدة', fmtNum(a.stagnant), 'clock', 'pink', '#/reports/stagnant')}
      ${d.can_financial ? stat('مبيعات آخر 30 يوماً', fmtMoney(d.sales_30d.total), 'cart', 'orange', '#/sales') : stat('فواتير آخر 30 يوماً', fmtNum(d.sales_30d.n), 'cart', 'orange', '#/sales')}
    </div>
    ${a.overdue_invoices || a.late_pos ? html`<div class="callout">${icon('alert')}<div>
      ${a.overdue_invoices ? html`<div>يوجد <b>${a.overdue_invoices}</b> فاتورة مورد متأخرة السداد.</div>` : ''}
      ${a.late_pos ? html`<div>يوجد <b>${a.late_pos}</b> أمر شراء تجاوز تاريخ التوريد المتوقع.</div>` : ''}
      <a href="#/alerts">عرض التفاصيل</a></div></div>` : ''}
    <div class="grid grid-main">
      <div class="card"><div class="card-head"><h2>حركة الكميات — آخر 14 يوماً</h2></div>
        <div class="card-body">${barChart([d.flow.map((x) => x.qty_in), d.flow.map((x) => x.qty_out)], labels, { names: ['وارد', 'صادر'] })}</div></div>
      <div class="card"><div class="card-head"><h2>${d.can_financial ? 'قيمة المخزون حسب التصنيف' : 'الكميات حسب التصنيف'}</h2></div>
        <div class="card-body">${donut(d.by_category.map((c) => ({ label: c.label, value: d.can_financial ? c.value : c.qty })), { center: d.can_financial ? fmtNum(t.value) : fmtNum(t.units) })}</div></div>
    </div>
    <div class="grid grid-main" style="margin-top:18px">
      <div class="card"><div class="card-head"><h2>آخر عمليات الإدخال والإخراج</h2><a href="#/movements" class="btn btn-sm btn-ghost">عرض الكل</a></div>
        <div class="card-body flush">${table([
          { label: 'التاريخ', render: (r) => html`<span class="nowrap small">${fmtDateTime(r.created_at)}</span>` },
          { label: 'النوع', render: (r) => moveBadge(r.type) },
          { label: 'المنتج', render: (r) => html`<a href="#/products/${r.product_id}">${r.product_name}</a>` },
          { label: 'المستودع', key: 'warehouse_name' },
          { label: 'الكمية', cls: 'n', render: (r) => qtyCell(r.qty_change) },
          { label: 'الرصيد', cls: 'n', render: (r) => fmtNum(r.qty_after) },
        ], d.recent, { empty: 'لم تُسجل أي حركة بعد' })}</div></div>
      <div class="card"><div class="card-head"><h2>المنتجات الأكثر حركة (30 يوماً)</h2></div>
        <div class="card-body">${hbarChart(d.top_moving.map((p) => ({ label: p.name, value: p.qty_out })))}</div></div>
    </div>`);
}
