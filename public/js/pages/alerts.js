import { api } from '../api.js';
import { html, icon, fmtNum, fmtMoney, fmtDate, table, pageHeader, can } from '../ui.js';

export async function render(view) {
  const a = await api.get('/api/alerts');
  const fin = can('reports.financial');
  const section = (title, ico, color, count, body, actions = '') => html`<div class="card alert-section" style="margin-bottom:18px">
    <div class="card-head"><h2><span class="stat-ico c-${color}" style="width:32px;height:32px">${icon(ico, 17)}</span>${title} <span class="pill-count">${fmtNum(count)}</span></h2><div class="row">${actions}</div></div>
    <div class="card-body flush">${body}</div></div>`;
  const prodLink = (p) => html`<a href="#/products/${p.id}"><b>${p.name}</b></a><br><small class="muted" dir="ltr">${p.sku}</small>`;
  view.innerHTML = String(html`${pageHeader('التنبيهات', 'المنتجات التي تحتاج إلى متابعة وإجراء')}
    ${section('نفد المخزون', 'x', 'red', a.out.length, table([
      { label: 'المنتج', render: prodLink }, { label: 'المورد', render: (p) => p.supplier_name || '—' },
      { label: 'الحد الأدنى', cls: 'n', render: (p) => fmtNum(p.min_stock) },
      { label: '', render: (p) => (can('stock.move') ? html`<a class="btn btn-sm btn-soft" href="#/operations?type=IN&product=${p.id}">إدخال كمية</a>` : '') },
    ], a.out, { empty: 'لا توجد منتجات نافدة 👍' }))}
    ${section('مخزون منخفض', 'alert', 'amber', a.low.length, table([
      { label: 'المنتج', render: prodLink }, { label: 'الكمية الحالية', cls: 'n', render: (p) => html`<b>${fmtNum(p.qty)}</b> ${p.unit}` },
      { label: 'الحد الأدنى', cls: 'n', render: (p) => fmtNum(p.min_stock) }, { label: 'المورد', render: (p) => p.supplier_name || '—' },
    ], a.low, { empty: 'لا توجد منتجات منخفضة المخزون' }))}
    ${section('تحتاج إعادة طلب', 'refresh', 'indigo', a.reorder.length, table([
      { label: 'المنتج', render: prodLink }, { label: 'الرصيد', cls: 'n', render: (p) => fmtNum(p.qty) },
      { label: 'قيد الطلب', cls: 'n', render: (p) => fmtNum(p.on_order) },
      { label: 'الكمية المقترحة', cls: 'n', render: (p) => html`<b>${fmtNum(p.suggested_qty)}</b>` },
      ...(fin ? [{ label: 'التكلفة التقديرية', cls: 'n', render: (p) => fmtMoney(p.est_cost) }] : []),
      { label: 'المورد', render: (p) => p.supplier_name || '—' },
    ], a.reorder, { empty: 'لا توجد منتجات تحتاج إعادة طلب' }), can('purchases.write') && a.reorder.length ? html`<a class="btn btn-sm btn-primary" href="#/purchases/new?reorder=1">${icon('truck')} إنشاء أمر شراء بالكميات المقترحة</a>` : '')}
    ${section(`منتجات راكدة (لم تتحرك منذ ${a.stagnant_days} يوماً)`, 'clock', 'pink', a.stagnant.length, table([
      { label: 'المنتج', render: prodLink }, { label: 'الرصيد', cls: 'n', render: (p) => fmtNum(p.qty) },
      ...(fin ? [{ label: 'القيمة المجمدة', cls: 'n', render: (p) => fmtMoney(p.value) }] : []),
      { label: 'آخر صرف', render: (p) => (p.last_out ? fmtDate(p.last_out) : 'لم يُصرف أبداً') },
      { label: 'أيام الركود', cls: 'n', render: (p) => fmtNum(p.idle_days) },
    ], a.stagnant, { empty: 'لا توجد منتجات راكدة' }))}
    ${can('purchases.read') ? html`
    ${section('فواتير موردين متأخرة السداد', 'money', 'red', a.overdue_invoices.length, table([
      { label: 'الفاتورة', render: (i) => html`<span class="mono" dir="ltr">${i.invoice_no}</span>` }, { label: 'المورد', key: 'supplier_name' },
      { label: 'تاريخ الاستحقاق', render: (i) => fmtDate(i.due_date) }, { label: 'المتبقي', cls: 'n', render: (i) => html`<b>${fmtMoney(i.balance)}</b>` },
    ], a.overdue_invoices, { empty: 'لا توجد فواتير متأخرة' }), html`<a class="btn btn-sm btn-ghost" href="#/purchases?tab=invoices&status=overdue">عرض الفواتير</a>`)}
    ${section('أوامر شراء متأخرة التوريد', 'truck', 'orange', a.late_pos.length, table([
      { label: 'رقم الأمر', render: (p) => html`<a href="#/purchases/${p.id}" class="mono" dir="ltr">${p.po_no}</a>` }, { label: 'المورد', key: 'supplier_name' },
      { label: 'التوريد المتوقع', render: (p) => fmtDate(p.expected_date) },
    ], a.late_pos, { empty: 'لا توجد أوامر متأخرة' }))}` : ''}`);
}
