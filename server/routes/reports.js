'use strict';
const { bad, round2, round4 } = require('../util');
const { can, audit } = require('../auth');
const { productQuery } = require('./catalog');
const { movementQuery } = require('./stock');
const { PO_STATUS } = require('./purchasing');
const { buildXlsx } = require('../xlsx');

const STATUS_LABEL = { ok: 'متوفر', low: 'منخفض', out: 'نافد', inactive: 'موقوف' };
const COST = "(CASE WHEN p.avg_cost > 0 THEN p.avg_cost ELSE p.purchase_price END)";

function dateRange(q, defDays = 30) {
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : new Date().toISOString().slice(0, 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : new Date(Date.now() - defDays * 86400000).toISOString().slice(0, 10);
  if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية');
  return { from, to };
}

function stagnantRows(db, days, warehouseId) {
  return db.all(`SELECT p.id, p.sku, p.name, c.name category_name, t.qty,
      ROUND(t.qty * ${COST}, 2) value,
      (SELECT MAX(created_at) FROM movements m WHERE m.product_id = p.id AND m.qty_change < 0 AND m.type IN ('SALE','OUT','TRANSFER_OUT','RETURN_OUT')) last_out,
      (SELECT MAX(created_at) FROM movements m WHERE m.product_id = p.id) last_movement,
      CAST(julianday('now') - julianday(COALESCE((SELECT MAX(created_at) FROM movements m WHERE m.product_id = p.id AND m.type IN ('SALE','OUT','RETURN_OUT')), p.created_at)) AS INTEGER) idle_days
    FROM products p
    JOIN (SELECT product_id, SUM(qty) qty FROM stock ${warehouseId ? 'WHERE warehouse_id = ' + Number(warehouseId) : ''} GROUP BY product_id) t ON t.product_id = p.id
    LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.deleted_at IS NULL AND p.active = 1 AND t.qty > 0
      AND COALESCE((SELECT MAX(created_at) FROM movements m WHERE m.product_id = p.id AND m.type IN ('SALE','OUT','RETURN_OUT')), p.created_at)
          < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
    ORDER BY idle_days DESC`, `-${Number(days)} days`);
}

const REPORTS = {
  inventory: {
    title: 'تقرير المخزون الحالي',
    build(db, q) {
      const rows = productQuery(db, { ...q, sort: q.sort || 'name' }, { forExport: true }).rows.map((r) => ({ ...r, status_label: STATUS_LABEL[r.status] }));
      return {
        columns: [
          { key: 'sku', label: 'SKU' }, { key: 'name', label: 'المنتج', width: 34 }, { key: 'category_name', label: 'التصنيف' },
          { key: 'qty', label: 'الكمية', type: 'number' }, { key: 'unit', label: 'الوحدة', width: 10 }, { key: 'min_stock', label: 'الحد الأدنى', type: 'number' },
          { key: 'avg_cost', label: 'متوسط التكلفة', type: 'money', financial: true }, { key: 'sale_price', label: 'سعر البيع', type: 'money' },
          { key: 'value', label: 'القيمة', type: 'money', financial: true }, { key: 'status_label', label: 'الحالة', width: 12 },
        ],
        rows,
        totals: { name: `الإجمالي (${rows.length} منتج)`, qty: round4(rows.reduce((a, r) => a + r.qty, 0)), value: round2(rows.reduce((a, r) => a + r.value, 0)) },
      };
    },
  },
  movements: {
    title: 'تقرير حركة المنتجات',
    build(db, q) {
      const { from, to } = dateRange(q);
      const rows = movementQuery(db, { ...q, from, to }, { forExport: true }).rows.map((r) => ({ ...r, created_local: r.created_at.replace('T', ' ').slice(0, 16) }));
      return {
        subtitle: `من ${from} إلى ${to}`,
        columns: [
          { key: 'created_local', label: 'التاريخ والوقت', width: 18 }, { key: 'ref_no', label: 'المرجع', width: 18 }, { key: 'type_label', label: 'النوع', width: 16 },
          { key: 'sku', label: 'SKU' }, { key: 'product_name', label: 'المنتج', width: 30 }, { key: 'warehouse_name', label: 'المستودع' },
          { key: 'qty_change', label: 'الكمية', type: 'number' }, { key: 'qty_before', label: 'قبل', type: 'number' }, { key: 'qty_after', label: 'بعد', type: 'number' },
          { key: 'reason', label: 'السبب', width: 34 }, { key: 'user_name', label: 'المستخدم' },
        ],
        rows,
        totals: {
          created_local: `${rows.length} حركة`,
          qty_change: round4(rows.reduce((a, r) => a + r.qty_change, 0)),
        },
      };
    },
  },
  purchases: {
    title: 'تقرير المشتريات',
    build(db, q) {
      const { from, to } = dateRange(q, 90);
      const ps = [from, to]; let w = '';
      if (q.supplier_id) { w = ' AND po.supplier_id = ?'; ps.push(Number(q.supplier_id)); }
      const rows = db.all(`SELECT po.po_no, po.order_date, po.status, s.name supplier_name, w.name warehouse_name, po.total,
        COALESCE((SELECT ROUND(SUM(qty_received * unit_cost),2) FROM po_items WHERE po_id = po.id),0) received_value,
        COALESCE((SELECT SUM(total) FROM supplier_invoices i WHERE i.po_id = po.id),0) invoiced,
        COALESCE((SELECT SUM(paid) FROM supplier_invoices i WHERE i.po_id = po.id),0) paid
        FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id
        WHERE po.order_date BETWEEN ? AND ? ${w} ORDER BY po.order_date DESC, po.id DESC`, ...ps)
        .map((r) => ({ ...r, status_label: PO_STATUS[r.status], due: round2(r.invoiced - r.paid) }));
      return {
        subtitle: `من ${from} إلى ${to}`,
        columns: [
          { key: 'po_no', label: 'رقم الأمر', width: 18 }, { key: 'order_date', label: 'التاريخ', width: 12 }, { key: 'supplier_name', label: 'المورد', width: 26 },
          { key: 'warehouse_name', label: 'المستودع' }, { key: 'status_label', label: 'الحالة', width: 14 }, { key: 'total', label: 'قيمة الأمر', type: 'money' },
          { key: 'received_value', label: 'قيمة المستلم', type: 'money' }, { key: 'invoiced', label: 'المفوتر', type: 'money' },
          { key: 'paid', label: 'المدفوع', type: 'money' }, { key: 'due', label: 'المستحق', type: 'money' },
        ],
        rows,
        totals: Object.fromEntries([['po_no', `${rows.length} أمر`], ...['total', 'received_value', 'invoiced', 'paid', 'due'].map((k) => [k, round2(rows.reduce((a, r) => a + r[k], 0))])]),
        financialReport: true,
      };
    },
  },
  sales: {
    title: 'تقرير المبيعات وأثرها على المخزون',
    build(db, q) {
      const { from, to } = dateRange(q);
      const ps = [from, to]; let w = '';
      if (q.warehouse_id) { w = ' AND s.warehouse_id = ?'; ps.push(Number(q.warehouse_id)); }
      const rows = db.all(`SELECT p.id, p.sku, p.name, SUM(si.qty) qty_sold, SUM(si.returned_qty) qty_returned,
          SUM(si.qty - si.returned_qty) net_qty, ROUND(SUM((si.qty - si.returned_qty) * si.unit_price),2) revenue,
          ROUND(SUM((si.qty - si.returned_qty) * si.unit_cost),2) cost,
          COALESCE((SELECT SUM(qty) FROM stock st WHERE st.product_id = p.id),0) current_qty, p.min_stock
        FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products p ON p.id = si.product_id
        WHERE s.created_at >= ? AND s.created_at < date(?, '+1 day') ${w}
        GROUP BY p.id ORDER BY revenue DESC`, ...ps).map((r) => ({ ...r, profit: round2(r.revenue - r.cost), margin: r.revenue ? round2(((r.revenue - r.cost) / r.revenue) * 100) : 0 }));
      const discounts = db.get(`SELECT COALESCE(SUM(discount),0) d, COUNT(*) n FROM sales s WHERE s.created_at >= ? AND s.created_at < date(?, '+1 day') ${w}`, ...ps);
      return {
        subtitle: `من ${from} إلى ${to} — عدد الفواتير: ${discounts.n} — إجمالي الخصومات: ${round2(discounts.d)}`,
        columns: [
          { key: 'sku', label: 'SKU' }, { key: 'name', label: 'المنتج', width: 30 }, { key: 'qty_sold', label: 'الكمية المباعة', type: 'number' },
          { key: 'qty_returned', label: 'المرتجع', type: 'number' }, { key: 'net_qty', label: 'صافي الخارج من المخزون', type: 'number' },
          { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'cost', label: 'التكلفة', type: 'money', financial: true },
          { key: 'profit', label: 'الربح', type: 'money', financial: true }, { key: 'margin', label: 'هامش %', type: 'number', financial: true },
          { key: 'current_qty', label: 'الرصيد الحالي', type: 'number' },
        ],
        rows,
        totals: Object.fromEntries([['sku', 'الإجمالي'], ...['qty_sold', 'qty_returned', 'net_qty', 'revenue', 'cost', 'profit'].map((k) => [k, round2(rows.reduce((a, r) => a + r[k], 0))])]),
      };
    },
  },
  stagnant: {
    title: 'تقرير المنتجات الراكدة',
    build(db, q) {
      const days = Math.max(1, Math.min(3650, parseInt(q.days, 10) || Number(db.setting('stagnant_days')) || 90));
      const rows = stagnantRows(db, days, q.warehouse_id).map((r) => ({ ...r, last_out: r.last_out ? r.last_out.slice(0, 10) : 'لم يُصرف أبداً' }));
      return {
        subtitle: `منتجات لها رصيد ولم يُصرف منها شيء منذ ${days} يوماً أو أكثر`,
        columns: [
          { key: 'sku', label: 'SKU' }, { key: 'name', label: 'المنتج', width: 30 }, { key: 'category_name', label: 'التصنيف' },
          { key: 'qty', label: 'الرصيد', type: 'number' }, { key: 'value', label: 'القيمة المجمدة', type: 'money', financial: true },
          { key: 'last_out', label: 'آخر صرف', width: 14 }, { key: 'idle_days', label: 'أيام الركود', type: 'number' },
        ],
        rows,
        totals: { sku: `${rows.length} منتج`, qty: round4(rows.reduce((a, r) => a + r.qty, 0)), value: round2(rows.reduce((a, r) => a + r.value, 0)) },
      };
    },
  },
  valuation: {
    title: 'تقرير قيمة المخزون',
    build(db, q) {
      const group = ['category', 'warehouse'].includes(q.group) ? q.group : 'category';
      const rows = group === 'warehouse'
        ? db.all(`SELECT w.name label, COUNT(DISTINCT CASE WHEN s.qty > 0 THEN s.product_id END) products, COALESCE(SUM(s.qty),0) qty,
            ROUND(COALESCE(SUM(s.qty * ${COST}),0),2) cost_value, ROUND(COALESCE(SUM(s.qty * p.sale_price),0),2) retail_value
            FROM warehouses w LEFT JOIN stock s ON s.warehouse_id = w.id LEFT JOIN products p ON p.id = s.product_id AND p.deleted_at IS NULL
            GROUP BY w.id ORDER BY cost_value DESC`)
        : db.all(`SELECT COALESCE(c.name, 'بدون تصنيف') label, COUNT(DISTINCT CASE WHEN t.qty > 0 THEN p.id END) products, COALESCE(SUM(t.qty),0) qty,
            ROUND(COALESCE(SUM(t.qty * ${COST}),0),2) cost_value, ROUND(COALESCE(SUM(t.qty * p.sale_price),0),2) retail_value
            FROM products p LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN (SELECT product_id, SUM(qty) qty FROM stock GROUP BY product_id) t ON t.product_id = p.id
            WHERE p.deleted_at IS NULL GROUP BY c.id ORDER BY cost_value DESC`);
      rows.forEach((r) => { r.potential_profit = round2(r.retail_value - r.cost_value); });
      return {
        subtitle: group === 'warehouse' ? 'حسب المستودع' : 'حسب التصنيف',
        columns: [
          { key: 'label', label: group === 'warehouse' ? 'المستودع' : 'التصنيف', width: 28 }, { key: 'products', label: 'عدد المنتجات', type: 'number' },
          { key: 'qty', label: 'إجمالي الكميات', type: 'number' }, { key: 'cost_value', label: 'القيمة بالتكلفة', type: 'money' },
          { key: 'retail_value', label: 'القيمة بسعر البيع', type: 'money' }, { key: 'potential_profit', label: 'الربح المتوقع', type: 'money' },
        ],
        rows,
        totals: Object.fromEntries([['label', 'الإجمالي'], ...['products', 'qty', 'cost_value', 'retail_value', 'potential_profit'].map((k) => [k, round2(rows.reduce((a, r) => a + r[k], 0))])]),
        financialReport: true,
      };
    },
  },
  supplier_balances: {
    title: 'تقرير أرصدة الموردين المستحقة',
    build(db) {
      const rows = db.all(`SELECT s.name, s.phone, COUNT(i.id) invoices, COALESCE(SUM(i.total),0) invoiced, COALESCE(SUM(i.paid),0) paid,
        ROUND(COALESCE(SUM(i.total - i.paid),0),2) due,
        ROUND(COALESCE(SUM(CASE WHEN i.due_date < date('now') THEN i.total - i.paid ELSE 0 END),0),2) overdue
        FROM suppliers s LEFT JOIN supplier_invoices i ON i.supplier_id = s.id GROUP BY s.id HAVING invoices > 0 ORDER BY due DESC`);
      return {
        columns: [
          { key: 'name', label: 'المورد', width: 28 }, { key: 'phone', label: 'الهاتف' }, { key: 'invoices', label: 'عدد الفواتير', type: 'number' },
          { key: 'invoiced', label: 'إجمالي الفواتير', type: 'money' }, { key: 'paid', label: 'المدفوع', type: 'money' },
          { key: 'due', label: 'المستحق', type: 'money' }, { key: 'overdue', label: 'متأخر السداد', type: 'money' },
        ],
        rows,
        totals: Object.fromEntries([['name', 'الإجمالي'], ...['invoiced', 'paid', 'due', 'overdue'].map((k) => [k, round2(rows.reduce((a, r) => a + r[k], 0))])]),
        financialReport: true,
      };
    },
  },
};

function runReport(db, user, name, q) {
  const def = REPORTS[name];
  if (!def) throw bad('تقرير غير معروف');
  const fin = can(user, 'reports.financial');
  const out = def.build(db, q);
  if (out.financialReport && !fin) throw require('../util').forbidden('هذا التقرير يتطلب صلاحية التقارير المالية');
  if (!fin) {
    const hidden = out.columns.filter((c) => c.financial).map((c) => c.key);
    out.columns = out.columns.filter((c) => !c.financial);
    out.rows = out.rows.map((r) => { const x = { ...r }; hidden.forEach((k) => delete x[k]); return x; });
    if (out.totals) hidden.forEach((k) => delete out.totals[k]);
  }
  return { name, title: def.title, generated_at: new Date().toISOString(), company: db.setting('company_name'), currency: db.setting('currency'), ...out };
}

function alerts(db) {
  const stagnantDays = Number(db.setting('stagnant_days')) || 90;
  const base = `SELECT p.id, p.sku, p.name, p.min_stock, p.reorder_qty, p.unit, s.name supplier_name, p.supplier_id, ${COST} unit_cost,
    COALESCE(t.qty,0) qty FROM products p LEFT JOIN (SELECT product_id, SUM(qty) qty FROM stock GROUP BY product_id) t ON t.product_id = p.id
    LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.deleted_at IS NULL AND p.active = 1`;
  const out = db.all(`${base} AND COALESCE(t.qty,0) <= 0 ORDER BY p.name`);
  const low = db.all(`${base} AND COALESCE(t.qty,0) > 0 AND p.min_stock > 0 AND COALESCE(t.qty,0) <= p.min_stock ORDER BY (COALESCE(t.qty,0) / p.min_stock), p.name`);
  // Pending quantities already on open purchase orders
  const pending = new Map(db.all(`SELECT i.product_id, SUM(i.qty_ordered - i.qty_received) q FROM po_items i JOIN purchase_orders po ON po.id = i.po_id
    WHERE po.status IN ('draft','ordered','partial') GROUP BY i.product_id`).map((r) => [r.product_id, r.q]));
  const reorder = [...out, ...low].filter((p) => p.min_stock > 0 || p.reorder_qty > 0).map((p) => {
    const onOrder = pending.get(p.id) || 0;
    const target = Math.max(p.reorder_qty, p.min_stock * 2 - p.qty, p.min_stock - p.qty + 1);
    const suggested = round4(Math.max(0, target - onOrder));
    return { ...p, on_order: onOrder, suggested_qty: suggested, est_cost: round2(suggested * p.unit_cost) };
  }).filter((p) => p.suggested_qty > 0);
  const stagnant = stagnantRows(db, stagnantDays);
  const overdueInvoices = db.all(`SELECT i.id, i.invoice_no, i.due_date, ROUND(i.total - i.paid,2) balance, s.name supplier_name FROM supplier_invoices i
    JOIN suppliers s ON s.id = i.supplier_id WHERE i.paid < i.total AND i.due_date < date('now') ORDER BY i.due_date`);
  const latePOs = db.all(`SELECT po.id, po.po_no, po.expected_date, s.name supplier_name FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.status IN ('ordered','partial') AND po.expected_date IS NOT NULL AND po.expected_date < date('now') ORDER BY po.expected_date`);
  return {
    out, low, reorder, stagnant, overdue_invoices: overdueInvoices, late_pos: latePOs, stagnant_days: stagnantDays,
    count: out.length + low.length + stagnant.length + overdueInvoices.length + latePOs.length,
  };
}

function register(r) {
  r.get('/api/dashboard', { perm: 'reports.read' }, ({ db, user }) => {
    const fin = can(user, 'reports.financial');
    const t = db.get(`SELECT COUNT(*) total,
        SUM(CASE WHEN p.active = 1 AND COALESCE(t.qty,0) > 0 AND NOT (p.min_stock > 0 AND t.qty <= p.min_stock) THEN 1 ELSE 0 END) available,
        SUM(CASE WHEN p.active = 1 AND COALESCE(t.qty,0) > 0 AND p.min_stock > 0 AND t.qty <= p.min_stock THEN 1 ELSE 0 END) low,
        SUM(CASE WHEN p.active = 1 AND COALESCE(t.qty,0) <= 0 THEN 1 ELSE 0 END) out_of_stock,
        ROUND(SUM(COALESCE(t.qty,0) * ${COST}),2) value,
        ROUND(SUM(COALESCE(t.qty,0) * p.sale_price),2) retail_value,
        SUM(COALESCE(t.qty,0)) units
      FROM products p LEFT JOIN (SELECT product_id, SUM(qty) qty FROM stock GROUP BY product_id) t ON t.product_id = p.id
      WHERE p.deleted_at IS NULL`);
    const topMoving = db.all(`SELECT p.id, p.sku, p.name, ROUND(SUM(-m.qty_change),4) qty_out, COUNT(*) moves,
        COALESCE((SELECT SUM(qty) FROM stock s WHERE s.product_id = p.id),0) current_qty
      FROM movements m JOIN products p ON p.id = m.product_id
      WHERE m.qty_change < 0 AND m.type IN ('SALE','OUT') AND m.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
      GROUP BY p.id ORDER BY qty_out DESC LIMIT 8`);
    const recent = db.all(`SELECT m.id, m.product_id, m.ref_no, m.type, m.qty_change, m.qty_after, m.created_at, m.reason, p.name product_name, p.sku,
        w.name warehouse_name, u.full_name user_name FROM movements m JOIN products p ON p.id = m.product_id
      JOIN warehouses w ON w.id = m.warehouse_id JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 10`);
    const days = 14;
    const flowRaw = db.all(`SELECT date(created_at) d, ROUND(SUM(CASE WHEN qty_change > 0 AND type NOT IN ('TRANSFER_IN') THEN qty_change ELSE 0 END),2) qty_in,
        ROUND(SUM(CASE WHEN qty_change < 0 AND type NOT IN ('TRANSFER_OUT') THEN -qty_change ELSE 0 END),2) qty_out
      FROM movements WHERE created_at >= date('now', ?) GROUP BY d`, `-${days - 1} days`);
    const flowMap = new Map(flowRaw.map((x) => [x.d, x]));
    const flow = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      flow.push(flowMap.get(d) || { d, qty_in: 0, qty_out: 0 });
    }
    const byCategory = db.all(`SELECT COALESCE(c.name,'بدون تصنيف') label, ROUND(SUM(COALESCE(t.qty,0) * ${COST}),2) value, SUM(COALESCE(t.qty,0)) qty
      FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN (SELECT product_id, SUM(qty) qty FROM stock GROUP BY product_id) t ON t.product_id = p.id
      WHERE p.deleted_at IS NULL GROUP BY c.id HAVING qty > 0 ORDER BY value DESC LIMIT 8`);
    const sales30 = db.get(`SELECT COUNT(*) n, ROUND(COALESCE(SUM(total),0),2) total, ROUND(COALESCE(SUM(total - cost_total),0),2) profit
      FROM sales WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')`);
    const a = alerts(db);
    return {
      totals: { ...t, value: fin ? t.value : null, retail_value: fin ? t.retail_value : null },
      top_moving: topMoving, recent, flow,
      by_category: byCategory.map((c) => (fin ? c : { label: c.label, qty: c.qty })),
      sales_30d: fin ? sales30 : { n: sales30.n },
      warehouses: db.get('SELECT COUNT(*) n FROM warehouses WHERE active = 1').n,
      alerts: { out: a.out.length, low: a.low.length, stagnant: a.stagnant.length, reorder: a.reorder.length, overdue_invoices: a.overdue_invoices.length, late_pos: a.late_pos.length },
      can_financial: fin,
    };
  });

  r.get('/api/alerts', { perm: 'reports.read' }, ({ db }) => alerts(db));
  r.get('/api/alerts/count', {}, ({ db }) => {
    const a = alerts(db);
    return { count: a.out.length + a.low.length, total: a.count };
  });

  r.get('/api/reports', { perm: 'reports.read' }, () => Object.entries(REPORTS).map(([k, v]) => ({ key: k, title: v.title })));
  r.get('/api/reports/:name', { perm: 'reports.read' }, (ctx) => {
    const rep = runReport(ctx.db, ctx.user, ctx.params.name, ctx.query);
    if (ctx.query.format === 'xlsx') {
      const buf = buildXlsx([{ name: rep.title, title: `${rep.company} — ${rep.title}${rep.subtitle ? ' — ' + rep.subtitle : ''}`, columns: rep.columns, rows: rep.rows, totals: rep.totals }]);
      const fname = `${ctx.params.name}-${new Date().toISOString().slice(0, 10)}.xlsx`;
      ctx.res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fname}"; filename*=UTF-8''${encodeURIComponent(rep.title)}.xlsx`,
        'Content-Length': buf.length, 'Cache-Control': 'no-store',
      });
      ctx.res.end(buf);
      audit(ctx.db, ctx, 'export_xlsx', 'report', ctx.params.name);
      return undefined;
    }
    return rep;
  });
}

module.exports = { register, alerts, runReport, REPORTS };
