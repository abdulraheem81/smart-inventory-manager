'use strict';
const { validate, bad, notFound, conflict, like, paging, round2, round4 } = require('../util');
const { applyMovement } = require('../inventory');
const { audit } = require('../auth');

const PO_STATUS = { draft: 'مسودة', ordered: 'تم الطلب', partial: 'مستلم جزئياً', received: 'مستلم بالكامل', cancelled: 'ملغي' };

function getPO(db, id) {
  const po = db.get(`SELECT po.*, s.name supplier_name, w.name warehouse_name, u.full_name user_name FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id JOIN users u ON u.id = po.user_id WHERE po.id = ?`, id);
  if (!po) throw notFound('أمر الشراء غير موجود');
  po.status_label = PO_STATUS[po.status];
  po.items = db.all('SELECT i.*, p.name product_name, p.sku, p.unit FROM po_items i JOIN products p ON p.id = i.product_id WHERE i.po_id = ? ORDER BY i.id', id);
  po.invoices = db.all('SELECT * FROM supplier_invoices WHERE po_id = ? ORDER BY id', id);
  po.receipts = db.all(`SELECT m.ref_no, m.created_at, p.name product_name, m.qty_change, m.unit_cost, u.full_name user_name FROM movements m
    JOIN products p ON p.id = m.product_id JOIN users u ON u.id = m.user_id WHERE m.doc_type = 'purchase' AND m.doc_id = ? ORDER BY m.id`, id);
  return po;
}

const poHeadSchema = {
  supplier_id: { type: 'id', required: true, label: 'المورد' },
  warehouse_id: { type: 'id', required: true, label: 'مستودع الاستلام' },
  order_date: { type: 'date', required: true, label: 'تاريخ الطلب' },
  expected_date: { type: 'date', label: 'تاريخ التوريد المتوقع' },
  notes: { type: 'string', maxLen: 1000, label: 'ملاحظات' },
  status: { type: 'enum', values: ['draft', 'ordered'], default: 'draft', label: 'الحالة' },
};
function poItems(db, body) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) throw bad('أضف صنفاً واحداً على الأقل لأمر الشراء');
  const seen = new Set();
  return items.map((it, i) => {
    const v = validate(it, {
      product_id: { type: 'id', required: true, label: `المنتج (سطر ${i + 1})` },
      qty_ordered: { type: 'number', required: true, gt: 0, max: 1e9, label: `الكمية (سطر ${i + 1})` },
      unit_cost: { type: 'number', required: true, min: 0, max: 1e10, label: `سعر الوحدة (سطر ${i + 1})` },
    });
    if (seen.has(v.product_id)) throw bad(`المنتج مكرر في السطر ${i + 1}`);
    seen.add(v.product_id);
    if (!db.get('SELECT 1 FROM products WHERE id = ? AND deleted_at IS NULL', v.product_id)) throw bad(`المنتج في السطر ${i + 1} غير موجود`);
    return v;
  });
}

function refreshInvoiceTotals(db, invoiceId) {
  const paid = db.get('SELECT COALESCE(SUM(amount),0) s FROM supplier_payments WHERE invoice_id = ?', invoiceId).s;
  db.run('UPDATE supplier_invoices SET paid = ? WHERE id = ?', round2(paid), invoiceId);
}

function register(r) {
  r.get('/api/purchase-orders', { perm: 'purchases.read' }, ({ db, query }) => {
    const w = ['1=1']; const ps = [];
    if (query.status) { w.push('po.status = ?'); ps.push(String(query.status)); }
    if (query.supplier_id) { w.push('po.supplier_id = ?'); ps.push(Number(query.supplier_id)); }
    if (query.q) { w.push("(po.po_no LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\')"); ps.push(like(query.q), like(query.q)); }
    const { limit, offset, page } = paging(query);
    const base = `FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id WHERE ${w.join(' AND ')}`;
    const total = db.get(`SELECT COUNT(*) n ${base}`, ...ps).n;
    const rows = db.all(`SELECT po.*, s.name supplier_name, w.name warehouse_name,
      (SELECT ROUND(SUM(qty_received * unit_cost),2) FROM po_items WHERE po_id = po.id) received_value,
      (SELECT COUNT(*) FROM po_items WHERE po_id = po.id) item_count ${base} ORDER BY po.id DESC LIMIT ? OFFSET ?`, ...ps, limit, offset)
      .map((x) => ({ ...x, status_label: PO_STATUS[x.status] }));
    return { rows, total, page, limit };
  });
  r.get('/api/purchase-orders/:id', { perm: 'purchases.read' }, ({ db, params }) => getPO(db, Number(params.id)));

  r.post('/api/purchase-orders', { perm: 'purchases.write', idempotent: true }, (ctx) => {
    const { db } = ctx;
    const h = validate(ctx.body, poHeadSchema);
    const items = poItems(db, ctx.body);
    if (!db.get('SELECT 1 FROM suppliers WHERE id = ? AND active = 1', h.supplier_id)) throw bad('المورد غير موجود أو موقوف');
    if (!db.get('SELECT 1 FROM warehouses WHERE id = ? AND active = 1', h.warehouse_id)) throw bad('المستودع غير موجود أو موقوف');
    return db.tx(() => {
      const no = db.nextNumber('PO');
      const total = round2(items.reduce((a, i) => a + i.qty_ordered * i.unit_cost, 0));
      const id = Number(db.run(`INSERT INTO purchase_orders(po_no, supplier_id, warehouse_id, status, order_date, expected_date, notes, total, user_id)
        VALUES (?,?,?,?,?,?,?,?,?)`, no, h.supplier_id, h.warehouse_id, h.status, h.order_date, h.expected_date, h.notes, total, ctx.user.id).lastInsertRowid);
      for (const it of items) db.run('INSERT INTO po_items(po_id, product_id, qty_ordered, unit_cost) VALUES (?,?,?,?)', id, it.product_id, it.qty_ordered, it.unit_cost);
      audit(db, ctx, 'create', 'purchase_order', id, { po_no: no, total });
      return getPO(db, id);
    });
  });

  r.put('/api/purchase-orders/:id', { perm: 'purchases.write' }, (ctx) => {
    const { db } = ctx; const id = Number(ctx.params.id);
    const h = validate(ctx.body, poHeadSchema);
    const items = poItems(db, ctx.body);
    return db.tx(() => {
      const po = getPO(db, id);
      if (!['draft', 'ordered'].includes(po.status) || po.items.some((i) => i.qty_received > 0)) throw conflict('لا يمكن تعديل أمر شراء بدأ استلامه أو مُغلق');
      const total = round2(items.reduce((a, i) => a + i.qty_ordered * i.unit_cost, 0));
      db.run(`UPDATE purchase_orders SET supplier_id=?, warehouse_id=?, status=?, order_date=?, expected_date=?, notes=?, total=?,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`, h.supplier_id, h.warehouse_id, h.status, h.order_date, h.expected_date, h.notes, total, id);
      db.run('DELETE FROM po_items WHERE po_id = ?', id);
      for (const it of items) db.run('INSERT INTO po_items(po_id, product_id, qty_ordered, unit_cost) VALUES (?,?,?,?)', id, it.product_id, it.qty_ordered, it.unit_cost);
      audit(db, ctx, 'update', 'purchase_order', id, { total });
      return getPO(db, id);
    });
  });

  r.post('/api/purchase-orders/:id/status', { perm: 'purchases.write' }, (ctx) => {
    const { db } = ctx; const id = Number(ctx.params.id);
    const { status } = validate(ctx.body, { status: { type: 'enum', values: ['ordered', 'cancelled', 'draft'], required: true, label: 'الحالة' } });
    return db.tx(() => {
      const po = getPO(db, id);
      if (['received', 'cancelled'].includes(po.status)) throw conflict('أمر الشراء مغلق ولا يمكن تغيير حالته');
      if (status === 'cancelled' && po.items.some((i) => i.qty_received > 0)) throw conflict('لا يمكن إلغاء أمر شراء تم استلام جزء منه');
      if (status === 'draft' && po.status !== 'ordered') throw conflict('تغيير غير مسموح');
      db.run("UPDATE purchase_orders SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", status, id);
      audit(db, ctx, 'status_' + status, 'purchase_order', id, { from: po.status });
      return getPO(db, id);
    });
  });

  r.post('/api/purchase-orders/:id/receive', { perm: 'purchases.receive', idempotent: true }, (ctx) => {
    const { db } = ctx; const id = Number(ctx.params.id);
    const h = validate(ctx.body, {
      notes: { type: 'string', maxLen: 500, label: 'ملاحظات' },
      update_cost: { type: 'bool', default: true },
    });
    const items = (Array.isArray(ctx.body.items) ? ctx.body.items : []).map((it, i) => validate(it, {
      po_item_id: { type: 'id', required: true, label: `البند (سطر ${i + 1})` },
      qty: { type: 'number', required: true, min: 0, max: 1e9, label: `الكمية المستلمة (سطر ${i + 1})` },
    })).filter((x) => x.qty > 0);
    if (!items.length) throw bad('أدخل كمية مستلمة لصنف واحد على الأقل');
    return db.tx(() => {
      const po = getPO(db, id);
      if (!['ordered', 'partial', 'draft'].includes(po.status)) throw conflict('لا يمكن الاستلام على أمر شراء ' + PO_STATUS[po.status]);
      const refNo = db.nextNumber('GRN');
      for (const it of items) {
        const line = po.items.find((x) => x.id === it.po_item_id);
        if (!line) throw bad('بند غير موجود في أمر الشراء');
        const remaining = round4(line.qty_ordered - line.qty_received);
        if (it.qty > remaining) throw conflict(`الكمية المستلمة للمنتج "${line.product_name}" (${it.qty}) أكبر من المتبقي (${remaining})`);
        db.run('UPDATE po_items SET qty_received = qty_received + ? WHERE id = ?', it.qty, line.id);
        applyMovement(db, { type: 'PURCHASE', productId: line.product_id, warehouseId: po.warehouse_id, qty: it.qty, unitCost: line.unit_cost,
          reason: `استلام أمر شراء ${po.po_no}${h.notes ? ' - ' + h.notes : ''}`, userId: ctx.user.id, refNo, docType: 'purchase', docId: id });
        if (h.update_cost) db.run('UPDATE products SET purchase_price = ? WHERE id = ?', line.unit_cost, line.product_id);
      }
      const left = db.get('SELECT SUM(qty_ordered - qty_received) l FROM po_items WHERE po_id = ?', id).l;
      db.run("UPDATE purchase_orders SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", left <= 0.00001 ? 'received' : 'partial', id);
      audit(db, ctx, 'receive', 'purchase_order', id, { ref_no: refNo, items });
      return { ref_no: refNo, po: getPO(db, id) };
    });
  });

  /* ----- Supplier invoices ----- */
  r.get('/api/invoices', { perm: 'purchases.read' }, ({ db, query }) => {
    const w = ['1=1']; const ps = [];
    if (query.supplier_id) { w.push('i.supplier_id = ?'); ps.push(Number(query.supplier_id)); }
    if (query.status === 'unpaid') w.push('i.paid = 0 AND i.total > 0');
    if (query.status === 'partial') w.push('i.paid > 0 AND i.paid < i.total');
    if (query.status === 'paid') w.push('i.paid >= i.total');
    if (query.status === 'overdue') w.push("i.paid < i.total AND i.due_date IS NOT NULL AND i.due_date < date('now')");
    if (query.q) { w.push("(i.invoice_no LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\')"); ps.push(like(query.q), like(query.q)); }
    return db.all(`SELECT i.*, s.name supplier_name, po.po_no, ROUND(i.total - i.paid, 2) balance,
      CASE WHEN i.paid >= i.total THEN 'paid' WHEN i.due_date IS NOT NULL AND i.due_date < date('now') THEN 'overdue' WHEN i.paid > 0 THEN 'partial' ELSE 'unpaid' END status
      FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN purchase_orders po ON po.id = i.po_id
      WHERE ${w.join(' AND ')} ORDER BY i.invoice_date DESC, i.id DESC LIMIT 500`, ...ps);
  });
  r.post('/api/invoices', { perm: 'purchases.write', idempotent: true }, (ctx) => {
    const { db } = ctx;
    const v = validate(ctx.body, {
      invoice_no: { type: 'string', required: true, maxLen: 60, label: 'رقم الفاتورة' },
      supplier_id: { type: 'id', required: true, label: 'المورد' },
      po_id: { type: 'id', label: 'أمر الشراء' },
      invoice_date: { type: 'date', required: true, label: 'تاريخ الفاتورة' },
      due_date: { type: 'date', label: 'تاريخ الاستحقاق' },
      total: { type: 'number', required: true, min: 0, max: 1e11, label: 'إجمالي الفاتورة' },
      notes: { type: 'string', maxLen: 1000, label: 'ملاحظات' },
    });
    if (v.due_date && v.due_date < v.invoice_date) throw bad('تاريخ الاستحقاق قبل تاريخ الفاتورة');
    if (!db.get('SELECT 1 FROM suppliers WHERE id = ?', v.supplier_id)) throw bad('المورد غير موجود');
    if (v.po_id) {
      const po = db.get('SELECT supplier_id FROM purchase_orders WHERE id = ?', v.po_id);
      if (!po) throw bad('أمر الشراء غير موجود');
      if (po.supplier_id !== v.supplier_id) throw bad('أمر الشراء لا يخص هذا المورد');
    }
    if (db.get('SELECT 1 FROM supplier_invoices WHERE supplier_id = ? AND invoice_no = ?', v.supplier_id, v.invoice_no)) throw conflict('رقم الفاتورة مسجل مسبقاً لهذا المورد');
    const id = Number(db.run(`INSERT INTO supplier_invoices(invoice_no, supplier_id, po_id, invoice_date, due_date, total, notes, user_id)
      VALUES (?,?,?,?,?,?,?,?)`, v.invoice_no, v.supplier_id, v.po_id, v.invoice_date, v.due_date, v.total, v.notes, ctx.user.id).lastInsertRowid);
    audit(db, ctx, 'create', 'invoice', id, v);
    return { id, ...v };
  });
  r.delete('/api/invoices/:id', { perm: 'purchases.write' }, (ctx) => {
    const { db } = ctx;
    if (db.get('SELECT 1 FROM supplier_payments WHERE invoice_id = ?', ctx.params.id)) throw conflict('لا يمكن حذف فاتورة عليها مدفوعات');
    if (!db.run('DELETE FROM supplier_invoices WHERE id = ?', ctx.params.id).changes) throw notFound();
    audit(db, ctx, 'delete', 'invoice', ctx.params.id);
    return { ok: true };
  });

  /* ----- Payments ----- */
  r.get('/api/payments', { perm: 'purchases.read' }, ({ db, query }) => {
    const w = ['1=1']; const ps = [];
    if (query.supplier_id) { w.push('p.supplier_id = ?'); ps.push(Number(query.supplier_id)); }
    return db.all(`SELECT p.*, s.name supplier_name, i.invoice_no, u.full_name user_name FROM supplier_payments p
      JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN supplier_invoices i ON i.id = p.invoice_id JOIN users u ON u.id = p.user_id
      WHERE ${w.join(' AND ')} ORDER BY p.paid_at DESC, p.id DESC LIMIT 500`, ...ps);
  });
  r.post('/api/payments', { perm: 'payments.write', idempotent: true }, (ctx) => {
    const { db } = ctx;
    const v = validate(ctx.body, {
      invoice_id: { type: 'id', required: true, label: 'الفاتورة' },
      amount: { type: 'number', required: true, gt: 0, max: 1e11, label: 'المبلغ' },
      method: { type: 'enum', values: ['cash', 'bank', 'cheque', 'card', 'other'], default: 'cash', label: 'طريقة الدفع' },
      reference: { type: 'string', maxLen: 100, label: 'المرجع' },
      paid_at: { type: 'date', required: true, label: 'تاريخ الدفع' },
      notes: { type: 'string', maxLen: 500, label: 'ملاحظات' },
    });
    return db.tx(() => {
      const inv = db.get('SELECT * FROM supplier_invoices WHERE id = ?', v.invoice_id);
      if (!inv) throw notFound('الفاتورة غير موجودة');
      const remaining = round2(inv.total - inv.paid);
      if (v.amount > remaining + 0.0001) throw conflict(`المبلغ أكبر من المتبقي على الفاتورة (${remaining})`);
      const id = Number(db.run(`INSERT INTO supplier_payments(supplier_id, invoice_id, amount, method, reference, paid_at, notes, user_id)
        VALUES (?,?,?,?,?,?,?,?)`, inv.supplier_id, inv.id, v.amount, v.method, v.reference, v.paid_at, v.notes, ctx.user.id).lastInsertRowid);
      refreshInvoiceTotals(db, inv.id);
      audit(db, ctx, 'create', 'payment', id, { ...v, invoice_no: inv.invoice_no });
      return { id, ...v, remaining: round2(remaining - v.amount) };
    });
  });
}

module.exports = { register, PO_STATUS };
