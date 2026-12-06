'use strict';
const { validate, bad, notFound, conflict, forbidden, like, paging, round2, round4 } = require('../util');
const { applyMovement, transfer, adjust, TYPE_LABELS } = require('../inventory');
const { audit, can } = require('../auth');

function lines(body, extra) {
  const items = Array.isArray(body.items) ? body.items : [body];
  if (!items.length) throw bad('أضف صنفاً واحداً على الأقل');
  if (items.length > 500) throw bad('عدد الأصناف كبير جداً في عملية واحدة');
  const seen = new Set();
  return items.map((it, i) => {
    const v = validate(it, { product_id: { type: 'id', required: true, label: `المنتج (سطر ${i + 1})` }, ...extra(i) });
    const k = v.product_id + ':' + (v.sale_item_id || '');
    if (seen.has(k)) throw bad(`المنتج مكرر في السطر ${i + 1}، اجمع الكميات في سطر واحد`);
    seen.add(k);
    return v;
  });
}

function movementQuery(db, q, { forExport = false } = {}) {
  const w = ['1=1']; const ps = [];
  if (q.product_id) { w.push('m.product_id = ?'); ps.push(Number(q.product_id)); }
  if (q.warehouse_id) { w.push('m.warehouse_id = ?'); ps.push(Number(q.warehouse_id)); }
  if (q.type) { const types = String(q.type).split(',').filter((t) => TYPE_LABELS[t]); if (types.length) { w.push(`m.type IN (${types.map(() => '?').join(',')})`); ps.push(...types); } }
  if (q.user_id) { w.push('m.user_id = ?'); ps.push(Number(q.user_id)); }
  if (q.from) { w.push('m.created_at >= ?'); ps.push(String(q.from)); }
  if (q.to) { w.push('m.created_at < date(?, \'+1 day\')'); ps.push(String(q.to)); }
  if (q.q) { w.push("(m.ref_no LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR m.reason LIKE ? ESCAPE '\\')"); ps.push(like(q.q), like(q.q), like(q.q), like(q.q)); }
  const base = `FROM movements m JOIN products p ON p.id = m.product_id JOIN warehouses w ON w.id = m.warehouse_id
    JOIN users u ON u.id = m.user_id LEFT JOIN warehouses cw ON cw.id = m.counterpart_warehouse_id WHERE ${w.join(' AND ')}`;
  const sel = `SELECT m.*, p.name product_name, p.sku, p.unit, w.name warehouse_name, cw.name counterpart_warehouse_name, u.full_name user_name ${base} ORDER BY m.id DESC`;
  if (forExport) return { rows: db.all(sel, ...ps).map((r) => ({ ...r, type_label: TYPE_LABELS[r.type] })) };
  const { limit, offset, page } = paging(q);
  const total = db.get(`SELECT COUNT(*) n ${base}`, ...ps).n;
  const rows = db.all(`${sel} LIMIT ? OFFSET ?`, ...ps, limit, offset).map((r) => ({ ...r, type_label: TYPE_LABELS[r.type] }));
  return { rows, total, page, limit };
}

function getSale(db, id) {
  const s = db.get(`SELECT s.*, w.name warehouse_name, u.full_name user_name FROM sales s JOIN warehouses w ON w.id = s.warehouse_id
    JOIN users u ON u.id = s.user_id WHERE s.id = ?`, id);
  if (!s) throw notFound('فاتورة البيع غير موجودة');
  s.items = db.all('SELECT si.*, p.name product_name, p.sku, p.unit FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id = ? ORDER BY si.id', id);
  return s;
}

function register(r) {
  r.get('/api/movements', { perm: 'reports.read' }, ({ db, query }) => movementQuery(db, query));
  r.get('/api/movements/types', {}, () => TYPE_LABELS);

  /** Generic stock in/out/returns (multi-line, all-or-nothing). */
  r.post('/api/stock/movements', { idempotent: true }, (ctx) => {
    const { db, user } = ctx;
    const head = validate(ctx.body, {
      type: { type: 'enum', values: ['IN', 'OUT', 'RETURN_IN', 'RETURN_OUT'], required: true, label: 'نوع الحركة' },
      warehouse_id: { type: 'id', required: true, label: 'المستودع' },
      reason: { type: 'string', required: true, maxLen: 500, label: 'سبب الحركة' },
    });
    if (!(can(user, 'stock.move') || (head.type === 'RETURN_IN' && can(user, 'sales.return')))) throw forbidden();
    const items = lines(ctx.body, (i) => ({
      qty: { type: 'number', required: true, gt: 0, max: 1e9, label: `الكمية (سطر ${i + 1})` },
      unit_cost: { type: 'number', min: 0, max: 1e10, label: `التكلفة (سطر ${i + 1})` },
    }));
    const result = db.tx(() => {
      const prefix = { IN: 'IN', OUT: 'OUT', RETURN_IN: 'RC', RETURN_OUT: 'RS' }[head.type];
      const refNo = db.nextNumber(prefix);
      const movs = items.map((it) => applyMovement(db, {
        type: head.type, productId: it.product_id, warehouseId: head.warehouse_id, qty: it.qty,
        unitCost: head.type === 'IN' ? it.unit_cost ?? undefined : undefined,
        reason: head.reason, userId: user.id, refNo, docType: 'manual',
      }));
      audit(db, ctx, 'stock_' + head.type.toLowerCase(), 'movement', refNo, { warehouse_id: head.warehouse_id, reason: head.reason, items });
      return { ref_no: refNo, movements: movs };
    });
    return result;
  });

  r.post('/api/stock/transfer', { perm: 'stock.transfer', idempotent: true }, (ctx) => {
    const { db, user } = ctx;
    const head = validate(ctx.body, {
      from_warehouse_id: { type: 'id', required: true, label: 'المستودع المصدر' },
      to_warehouse_id: { type: 'id', required: true, label: 'المستودع الوجهة' },
      reason: { type: 'string', required: true, maxLen: 500, label: 'سبب التحويل' },
    });
    if (head.from_warehouse_id === head.to_warehouse_id) throw bad('لا يمكن التحويل إلى نفس المستودع');
    const items = lines(ctx.body, (i) => ({ qty: { type: 'number', required: true, gt: 0, max: 1e9, label: `الكمية (سطر ${i + 1})` } }));
    return db.tx(() => {
      const res = items.map((it) => transfer(db, { productId: it.product_id, fromWarehouseId: head.from_warehouse_id, toWarehouseId: head.to_warehouse_id, qty: it.qty, reason: head.reason, userId: user.id }));
      audit(db, ctx, 'stock_transfer', 'movement', res.map((x) => x.ref_no).join(','), { ...head, items });
      return { ref_no: res[0].ref_no, transfers: res };
    });
  });

  r.post('/api/stock/adjust', { perm: 'stock.adjust', idempotent: true }, (ctx) => {
    const { db, user } = ctx;
    const head = validate(ctx.body, {
      warehouse_id: { type: 'id', required: true, label: 'المستودع' },
      reason: { type: 'string', required: true, maxLen: 500, label: 'سبب التسوية' },
    });
    const items = lines(ctx.body, (i) => ({ counted_qty: { type: 'number', required: true, min: 0, max: 1e9, label: `الكمية الفعلية (سطر ${i + 1})` } }));
    return db.tx(() => {
      const res = items.map((it) => adjust(db, { productId: it.product_id, warehouseId: head.warehouse_id, countedQty: it.counted_qty, reason: head.reason, userId: user.id }));
      audit(db, ctx, 'stock_adjust', 'movement', res.map((x) => x.ref_no).join(','), { ...head, items });
      return { ref_no: res[0].ref_no, adjustments: res };
    });
  });

  /* ----- Sales ----- */
  r.get('/api/sales', { perm: 'sales.read' }, ({ db, query }) => {
    const w = ['1=1']; const ps = [];
    if (query.q) { w.push("(s.sale_no LIKE ? ESCAPE '\\' OR s.customer_name LIKE ? ESCAPE '\\')"); ps.push(like(query.q), like(query.q)); }
    if (query.from) { w.push('s.created_at >= ?'); ps.push(String(query.from)); }
    if (query.to) { w.push("s.created_at < date(?, '+1 day')"); ps.push(String(query.to)); }
    if (query.warehouse_id) { w.push('s.warehouse_id = ?'); ps.push(Number(query.warehouse_id)); }
    const { limit, offset, page } = paging(query);
    const base = `FROM sales s JOIN warehouses w ON w.id = s.warehouse_id JOIN users u ON u.id = s.user_id WHERE ${w.join(' AND ')}`;
    const total = db.get(`SELECT COUNT(*) n ${base}`, ...ps).n;
    const rows = db.all(`SELECT s.*, w.name warehouse_name, u.full_name user_name,
      (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) item_count ${base} ORDER BY s.id DESC LIMIT ? OFFSET ?`, ...ps, limit, offset);
    return { rows, total, page, limit };
  });
  r.get('/api/sales/:id', { perm: 'sales.read' }, ({ db, params }) => getSale(db, Number(params.id)));

  r.post('/api/sales', { perm: 'sales.create', idempotent: true }, (ctx) => {
    const { db, user } = ctx;
    const head = validate(ctx.body, {
      warehouse_id: { type: 'id', required: true, label: 'المستودع' },
      customer_name: { type: 'string', maxLen: 150, label: 'اسم العميل' },
      discount: { type: 'number', min: 0, max: 1e10, default: 0, label: 'الخصم' },
      notes: { type: 'string', maxLen: 1000, label: 'ملاحظات' },
    });
    const items = lines(ctx.body, (i) => ({
      qty: { type: 'number', required: true, gt: 0, max: 1e9, label: `الكمية (سطر ${i + 1})` },
      unit_price: { type: 'number', min: 0, max: 1e10, label: `سعر البيع (سطر ${i + 1})` },
    }));
    return db.tx(() => {
      const saleNo = db.nextNumber('SO');
      let subtotal = 0; let cost = 0;
      const prepared = items.map((it) => {
        const p = db.get('SELECT id, sale_price, avg_cost, purchase_price FROM products WHERE id = ? AND deleted_at IS NULL', it.product_id);
        if (!p) throw notFound('منتج غير موجود في الفاتورة');
        const price = it.unit_price ?? p.sale_price;
        const unitCost = p.avg_cost || p.purchase_price || 0;
        subtotal += price * it.qty; cost += unitCost * it.qty;
        return { ...it, unit_price: price, unit_cost: unitCost };
      });
      subtotal = round2(subtotal);
      if (head.discount > subtotal) throw bad('الخصم أكبر من إجمالي الفاتورة');
      const saleId = Number(db.run(`INSERT INTO sales(sale_no, warehouse_id, customer_name, notes, subtotal, discount, total, cost_total, user_id)
        VALUES (?,?,?,?,?,?,?,?,?)`, saleNo, head.warehouse_id, head.customer_name, head.notes, subtotal, head.discount,
      round2(subtotal - head.discount), round2(cost), user.id).lastInsertRowid);
      for (const it of prepared) {
        db.run('INSERT INTO sale_items(sale_id, product_id, qty, unit_price, unit_cost) VALUES (?,?,?,?,?)', saleId, it.product_id, it.qty, it.unit_price, round4(it.unit_cost));
        applyMovement(db, { type: 'SALE', productId: it.product_id, warehouseId: head.warehouse_id, qty: it.qty, unitPrice: it.unit_price,
          unitCost: it.unit_cost, reason: `فاتورة بيع ${saleNo}${head.customer_name ? ' - ' + head.customer_name : ''}`, userId: user.id, refNo: saleNo, docType: 'sale', docId: saleId });
      }
      audit(db, ctx, 'create', 'sale', saleId, { sale_no: saleNo, total: round2(subtotal - head.discount) });
      return getSale(db, saleId);
    });
  });

  r.post('/api/sales/:id/return', { perm: 'sales.return', idempotent: true }, (ctx) => {
    const { db, user } = ctx; const saleId = Number(ctx.params.id);
    const head = validate(ctx.body, { reason: { type: 'string', required: true, maxLen: 500, label: 'سبب الإرجاع' } });
    const items = (Array.isArray(ctx.body.items) ? ctx.body.items : []).map((it, i) => validate(it, {
      sale_item_id: { type: 'id', required: true, label: `بند الفاتورة (سطر ${i + 1})` },
      qty: { type: 'number', required: true, gt: 0, label: `كمية الإرجاع (سطر ${i + 1})` },
    }));
    if (!items.length) throw bad('حدد الأصناف المرتجعة');
    return db.tx(() => {
      const sale = getSale(db, saleId);
      const refNo = db.nextNumber('RC');
      for (const it of items) {
        const si = sale.items.find((x) => x.id === it.sale_item_id);
        if (!si) throw bad('بند غير موجود في هذه الفاتورة');
        if (it.qty > round4(si.qty - si.returned_qty)) throw conflict(`كمية الإرجاع للمنتج "${si.product_name}" أكبر من الكمية المتبقية (${round4(si.qty - si.returned_qty)})`);
        db.run('UPDATE sale_items SET returned_qty = returned_qty + ? WHERE id = ?', it.qty, si.id);
        applyMovement(db, { type: 'RETURN_IN', productId: si.product_id, warehouseId: sale.warehouse_id, qty: it.qty, unitCost: si.unit_cost,
          unitPrice: si.unit_price, reason: `مرتجع من فاتورة ${sale.sale_no}: ${head.reason}`, userId: user.id, refNo, docType: 'sale_return', docId: saleId });
      }
      const left = db.get('SELECT SUM(qty - returned_qty) l FROM sale_items WHERE sale_id = ?', saleId).l;
      db.run('UPDATE sales SET status = ? WHERE id = ?', left <= 0.00001 ? 'returned' : 'partially_returned', saleId);
      audit(db, ctx, 'return', 'sale', saleId, { ref_no: refNo, items, reason: head.reason });
      return { ref_no: refNo, sale: getSale(db, saleId) };
    });
  });
}

module.exports = { register, movementQuery };
