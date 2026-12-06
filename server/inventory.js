'use strict';
/**
 * Inventory engine — the ONLY code path that changes stock balances.
 * Every change writes an immutable movement row with before/after balances,
 * reason, user and timestamp, inside a write transaction.
 */
const { bad, conflict, notFound, round4 } = require('./util');

const DIRECTION = {
  OPENING: +1, IN: +1, PURCHASE: +1, RETURN_IN: +1, TRANSFER_IN: +1,
  OUT: -1, SALE: -1, RETURN_OUT: -1, TRANSFER_OUT: -1,
  ADJUST: 0, // signed
};

const TYPE_LABELS = {
  OPENING: 'رصيد افتتاحي', IN: 'إدخال', OUT: 'إخراج', SALE: 'بيع', PURCHASE: 'استلام مشتريات',
  RETURN_IN: 'مرتجع من عميل', RETURN_OUT: 'مرتجع إلى مورد', ADJUST: 'تسوية جرد',
  TRANSFER_OUT: 'تحويل صادر', TRANSFER_IN: 'تحويل وارد',
};

function loadProduct(db, productId) {
  const p = db.get('SELECT id, name, sku, active, deleted_at, avg_cost, purchase_price FROM products WHERE id = ?', productId);
  if (!p || p.deleted_at) throw notFound('المنتج غير موجود');
  if (!p.active) throw bad(`المنتج "${p.name}" موقوف ولا يمكن تحريكه`);
  return p;
}
function loadWarehouse(db, warehouseId) {
  const w = db.get('SELECT id, name, active FROM warehouses WHERE id = ?', warehouseId);
  if (!w) throw notFound('المستودع غير موجود');
  if (!w.active) throw bad(`المستودع "${w.name}" موقوف`);
  return w;
}

/**
 * Apply one stock movement. Must be called inside db.tx().
 * @param {object} o
 *  type, productId, warehouseId, qty (>0 magnitude; for ADJUST signed delta), reason, userId,
 *  unitCost?, unitPrice?, docType?, docId?, refNo, counterpartWarehouseId?
 */
function applyMovement(db, o) {
  if (db._txDepth === 0) throw new Error('applyMovement must run inside a transaction');
  const dir = DIRECTION[o.type];
  if (dir === undefined) throw bad('نوع حركة غير معروف');
  const qty = round4(Number(o.qty));
  if (!Number.isFinite(qty) || qty === 0 || (dir !== 0 && qty < 0)) throw bad('الكمية يجب أن تكون أكبر من صفر');
  if (!o.reason || !String(o.reason).trim()) throw bad('يجب تسجيل سبب الحركة');

  const product = loadProduct(db, o.productId);
  const wh = loadWarehouse(db, o.warehouseId);

  db.run('INSERT OR IGNORE INTO stock(product_id, warehouse_id, qty) VALUES (?, ?, 0)', product.id, wh.id);
  const before = db.get('SELECT qty FROM stock WHERE product_id = ? AND warehouse_id = ?', product.id, wh.id).qty;
  const change = dir === 0 ? qty : dir * qty;
  const after = round4(before + change);
  if (after < 0) {
    throw conflict(`الكمية غير كافية للمنتج "${product.name}" في مستودع "${wh.name}". المتوفر: ${before}، المطلوب: ${Math.abs(change)}`);
  }

  // Compare-and-set: the row must still hold the balance we read.
  const upd = db.run(
    "UPDATE stock SET qty = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE product_id = ? AND warehouse_id = ? AND qty = ?",
    after, product.id, wh.id, before,
  );
  if (upd.changes !== 1) throw conflict('تغيّر الرصيد أثناء تنفيذ العملية، أعد المحاولة');

  // Weighted-average cost update on incoming goods with a cost.
  if (change > 0 && o.unitCost !== undefined && o.unitCost !== null && ['PURCHASE', 'IN', 'OPENING'].includes(o.type)) {
    const totalBefore = db.get('SELECT COALESCE(SUM(qty),0) q FROM stock WHERE product_id = ?', product.id).q - change;
    const oldCost = product.avg_cost || product.purchase_price || 0;
    const base = Math.max(totalBefore, 0);
    const newAvg = base + change > 0 ? (base * oldCost + change * Number(o.unitCost)) / (base + change) : Number(o.unitCost);
    db.run('UPDATE products SET avg_cost = ? WHERE id = ?', round4(newAvg), product.id);
  }

  const unitCost = o.unitCost ?? (product.avg_cost || product.purchase_price || 0);
  const res = db.run(
    `INSERT INTO movements(ref_no, type, product_id, warehouse_id, qty_change, qty_before, qty_after, unit_cost, unit_price,
       reason, doc_type, doc_id, counterpart_warehouse_id, user_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')))`,
    o.refNo, o.type, product.id, wh.id, change, before, after, round4(unitCost), o.unitPrice ?? null,
    String(o.reason).trim().slice(0, 500), o.docType ?? null, o.docId ?? null, o.counterpartWarehouseId ?? null, o.userId, o.createdAt ?? null,
  );
  return { id: Number(res.lastInsertRowid), type: o.type, product_id: product.id, product_name: product.name, warehouse_name: wh.name, warehouse_id: wh.id, qty_before: before, qty_after: after, qty_change: change };
}

function transfer(db, { productId, fromWarehouseId, toWarehouseId, qty, reason, userId }) {
  if (Number(fromWarehouseId) === Number(toWarehouseId)) throw bad('لا يمكن التحويل إلى نفس المستودع');
  return db.tx(() => {
    const refNo = db.nextNumber('TR');
    const out = applyMovement(db, { type: 'TRANSFER_OUT', productId, warehouseId: fromWarehouseId, qty, reason, userId, refNo, counterpartWarehouseId: toWarehouseId, docType: 'transfer' });
    const inn = applyMovement(db, { type: 'TRANSFER_IN', productId, warehouseId: toWarehouseId, qty, reason, userId, refNo, counterpartWarehouseId: fromWarehouseId, docType: 'transfer' });
    return { ref_no: refNo, movements: [out, inn] };
  });
}

function adjust(db, { productId, warehouseId, countedQty, reason, userId }) {
  return db.tx(() => {
    db.run('INSERT OR IGNORE INTO stock(product_id, warehouse_id, qty) VALUES (?, ?, 0)', productId, warehouseId);
    loadProduct(db, productId); loadWarehouse(db, warehouseId);
    const cur = db.get('SELECT qty FROM stock WHERE product_id = ? AND warehouse_id = ?', productId, warehouseId).qty;
    const delta = round4(Number(countedQty) - cur);
    if (delta === 0) throw bad('الكمية المعدودة مساوية للرصيد الحالي، لا حاجة للتسوية');
    const refNo = db.nextNumber('ADJ');
    const m = applyMovement(db, { type: 'ADJUST', productId, warehouseId, qty: delta, reason, userId, refNo, docType: 'adjustment' });
    return { ref_no: refNo, movements: [m] };
  });
}

/** Ledger integrity: every balance must equal the sum of its movements. */
function verifyLedger(db) {
  return db.all(`
    SELECT s.product_id, s.warehouse_id, s.qty AS balance, COALESCE(m.total, 0) AS ledger
    FROM stock s
    LEFT JOIN (SELECT product_id, warehouse_id, SUM(qty_change) total FROM movements GROUP BY product_id, warehouse_id) m
      ON m.product_id = s.product_id AND m.warehouse_id = s.warehouse_id
    WHERE ABS(s.qty - COALESCE(m.total, 0)) > 0.0001`);
}

module.exports = { applyMovement, transfer, adjust, verifyLedger, DIRECTION, TYPE_LABELS };
