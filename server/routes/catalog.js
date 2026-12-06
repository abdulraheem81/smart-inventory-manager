'use strict';
const { validate, bad, notFound, conflict, like, paging, sniffImage, round2 } = require('../util');
const { applyMovement } = require('../inventory');
const { audit } = require('../auth');

const productSchema = {
  name: { type: 'string', required: true, maxLen: 200, label: 'اسم المنتج' },
  sku: { type: 'string', required: true, maxLen: 64, pattern: /^[A-Za-z0-9؀-ۿ._\-/]+$/, patternMsg: 'رمز SKU يجب أن يحتوي على حروف وأرقام والرموز - _ . / فقط وبدون مسافات', label: 'رمز SKU' },
  barcode: { type: 'string', maxLen: 64, pattern: /^[A-Za-z0-9\-]+$/, patternMsg: 'الباركود يجب أن يحتوي على أرقام وحروف لاتينية فقط', label: 'الباركود' },
  description: { type: 'string', maxLen: 2000, label: 'الوصف' },
  category_id: { type: 'id', label: 'التصنيف' },
  supplier_id: { type: 'id', label: 'المورد' },
  unit: { type: 'string', maxLen: 30, default: 'قطعة', label: 'الوحدة' },
  purchase_price: { type: 'number', min: 0, max: 1e10, default: 0, label: 'سعر الشراء' },
  sale_price: { type: 'number', min: 0, max: 1e10, default: 0, label: 'سعر البيع' },
  min_stock: { type: 'number', min: 0, max: 1e9, default: 0, label: 'الحد الأدنى للمخزون' },
  reorder_qty: { type: 'number', min: 0, max: 1e9, default: 0, label: 'كمية إعادة الطلب' },
  storage_location: { type: 'string', maxLen: 100, label: 'موقع التخزين' },
  active: { type: 'bool', default: true, label: 'الحالة' },
};

const toId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

const STATUS_SQL = `CASE WHEN p.active = 0 THEN 'inactive' WHEN COALESCE(t.qty,0) <= 0 THEN 'out'
  WHEN p.min_stock > 0 AND COALESCE(t.qty,0) <= p.min_stock THEN 'low' ELSE 'ok' END`;

function productQuery(db, q, { forExport = false } = {}) {
  const where = ['p.deleted_at IS NULL']; const params = [];
  const whId = toId(q.warehouse_id);
  if (q.q) { where.push("(p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.barcode LIKE ? ESCAPE '\\')"); params.push(like(q.q), like(q.q), like(q.q)); }
  if (q.category_id) { where.push('p.category_id = ?'); params.push(Number(q.category_id)); }
  if (q.supplier_id) { where.push('p.supplier_id = ?'); params.push(Number(q.supplier_id)); }
  if (q.status) { where.push(`${STATUS_SQL} = ?`); params.push(String(q.status)); }
  const sorts = { name: 'p.name', sku: 'p.sku', qty: 'qty', value: 'value', updated: 'p.updated_at', price: 'p.sale_price' };
  const sort = sorts[q.sort] || 'p.name';
  const dir = q.dir === 'desc' ? 'DESC' : 'ASC';
  const base = `FROM products p
    LEFT JOIN (SELECT product_id, SUM(qty) qty FROM stock ${whId ? 'WHERE warehouse_id = ' + whId : ''} GROUP BY product_id) t ON t.product_id = p.id
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN suppliers s ON s.id = p.supplier_id
    WHERE ${where.join(' AND ')}`;
  const select = `SELECT p.id, p.sku, p.barcode, p.name, p.unit, p.purchase_price, p.sale_price, p.avg_cost, p.min_stock, p.reorder_qty,
    p.storage_location, p.has_image, p.active, p.version, p.updated_at, p.category_id, p.supplier_id,
    c.name category_name, s.name supplier_name, COALESCE(t.qty,0) qty,
    ROUND(COALESCE(t.qty,0) * (CASE WHEN p.avg_cost > 0 THEN p.avg_cost ELSE p.purchase_price END), 2) value,
    ${STATUS_SQL} status ${base}`;
  if (forExport) return { rows: db.all(`${select} ORDER BY ${sort} ${dir}, p.id`, ...params) };
  const { limit, offset, page } = paging(q);
  const total = db.get(`SELECT COUNT(*) n ${base}`, ...params).n;
  const rows = db.all(`${select} ORDER BY ${sort} ${dir}, p.id LIMIT ? OFFSET ?`, ...params, limit, offset);
  return { rows, total, page, limit };
}

function getProduct(db, id) {
  const p = db.get(`SELECT p.*, c.name category_name, s.name supplier_name FROM products p
    LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN suppliers s ON s.id = p.supplier_id
    WHERE p.id = ? AND p.deleted_at IS NULL`, id);
  if (!p) throw notFound('المنتج غير موجود');
  p.stock = db.all(`SELECT w.id warehouse_id, w.name warehouse_name, w.code, COALESCE(s.qty,0) qty, s.bin_location
    FROM warehouses w LEFT JOIN stock s ON s.warehouse_id = w.id AND s.product_id = ?
    WHERE w.active = 1 OR COALESCE(s.qty,0) <> 0 ORDER BY w.name`, id);
  p.qty = round2(p.stock.reduce((a, s) => a + s.qty, 0));
  p.recent_movements = db.all(`SELECT m.*, w.name warehouse_name, u.full_name user_name FROM movements m
    JOIN warehouses w ON w.id = m.warehouse_id JOIN users u ON u.id = m.user_id
    WHERE m.product_id = ? ORDER BY m.id DESC LIMIT 20`, id);
  return p;
}

function checkRefs(db, v) {
  if (v.category_id && !db.get('SELECT 1 FROM categories WHERE id = ?', v.category_id)) throw bad('التصنيف غير موجود');
  if (v.supplier_id && !db.get('SELECT 1 FROM suppliers WHERE id = ?', v.supplier_id)) throw bad('المورد غير موجود');
}
function checkUnique(db, v, exceptId = 0) {
  const s = db.get('SELECT id, deleted_at FROM products WHERE sku = ? AND id <> ?', v.sku, exceptId);
  if (s) throw conflict(s.deleted_at ? `رمز SKU "${v.sku}" مستخدم لمنتج محذوف سابقاً` : `رمز SKU "${v.sku}" مستخدم لمنتج آخر`);
  if (v.barcode) {
    const b = db.get('SELECT id FROM products WHERE barcode = ? AND id <> ?', v.barcode, exceptId);
    if (b) throw conflict(`الباركود "${v.barcode}" مستخدم لمنتج آخر`);
  }
}

function register(r) {
  /* ----- Categories ----- */
  r.get('/api/categories', { perm: 'products.read' }, ({ db }) =>
    db.all('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL) product_count FROM categories c ORDER BY name'));
  r.post('/api/categories', { perm: 'products.write' }, (ctx) => {
    const v = validate(ctx.body, { name: { type: 'string', required: true, maxLen: 100, label: 'اسم التصنيف' } });
    if (ctx.db.get('SELECT 1 FROM categories WHERE name = ?', v.name)) throw conflict('التصنيف موجود مسبقاً');
    const id = Number(ctx.db.run('INSERT INTO categories(name) VALUES (?)', v.name).lastInsertRowid);
    audit(ctx.db, ctx, 'create', 'category', id, v);
    return { id, ...v };
  });
  r.put('/api/categories/:id', { perm: 'products.write' }, (ctx) => {
    const v = validate(ctx.body, { name: { type: 'string', required: true, maxLen: 100, label: 'اسم التصنيف' } });
    if (ctx.db.get('SELECT 1 FROM categories WHERE name = ? AND id <> ?', v.name, ctx.params.id)) throw conflict('التصنيف موجود مسبقاً');
    if (!ctx.db.run('UPDATE categories SET name = ? WHERE id = ?', v.name, ctx.params.id).changes) throw notFound();
    audit(ctx.db, ctx, 'update', 'category', ctx.params.id, v);
    return { ok: true };
  });
  r.delete('/api/categories/:id', { perm: 'products.delete' }, (ctx) => {
    if (ctx.db.get('SELECT 1 FROM products WHERE category_id = ?', ctx.params.id)) throw conflict('لا يمكن حذف تصنيف مرتبط بمنتجات');
    if (!ctx.db.run('DELETE FROM categories WHERE id = ?', ctx.params.id).changes) throw notFound();
    audit(ctx.db, ctx, 'delete', 'category', ctx.params.id);
    return { ok: true };
  });

  /* ----- Products ----- */
  r.get('/api/products', { perm: 'products.read' }, ({ db, query }) => productQuery(db, query));
  r.get('/api/products/lookup', { perm: 'products.read' }, ({ db, query }) => {
    const code = String(query.code || '').trim();
    if (!code) throw bad('أدخل الرمز أو الباركود');
    const p = db.get('SELECT id FROM products WHERE (barcode = ? OR sku = ?) AND deleted_at IS NULL', code, code);
    if (!p) throw notFound('لم يتم العثور على منتج بهذا الرمز');
    return getProduct(db, p.id);
  });
  r.get('/api/products/options', { perm: 'products.read' }, ({ db, query }) => {
    const params = []; let w = 'p.deleted_at IS NULL AND p.active = 1';
    if (query.q) { w += " AND (p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.barcode = ?)"; params.push(like(query.q), like(query.q), String(query.q)); }
    const wh = toId(query.warehouse_id);
    return db.all(`SELECT p.id, p.name, p.sku, p.barcode, p.unit, p.sale_price, p.purchase_price, p.avg_cost,
      COALESCE((SELECT SUM(qty) FROM stock s WHERE s.product_id = p.id ${wh ? 'AND s.warehouse_id = ' + wh : ''}),0) qty
      FROM products p WHERE ${w} ORDER BY p.name LIMIT 30`, ...params);
  });
  r.get('/api/products/:id', { perm: 'products.read' }, ({ db, params }) => getProduct(db, Number(params.id)));

  r.post('/api/products', { perm: 'products.write', idempotent: true }, (ctx) => {
    const { db } = ctx;
    if ('qty' in ctx.body || 'quantity' in ctx.body) throw bad('لا يمكن تحديد الرصيد مباشرة. استخدم "الرصيد الافتتاحي" أو حركة إدخال');
    const v = validate(ctx.body, productSchema);
    const init = validate(ctx.body, {
      initial_qty: { type: 'number', min: 0, max: 1e9, default: 0, label: 'الرصيد الافتتاحي' },
      initial_warehouse_id: { type: 'id', label: 'مستودع الرصيد الافتتاحي' },
    });
    if (init.initial_qty > 0 && !init.initial_warehouse_id) throw bad('حدد المستودع للرصيد الافتتاحي');
    checkRefs(db, v);
    return db.tx(() => {
      checkUnique(db, v);
      const res = db.run(`INSERT INTO products(sku, barcode, name, description, category_id, supplier_id, unit, purchase_price, avg_cost,
        sale_price, min_stock, reorder_qty, storage_location, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      v.sku, v.barcode, v.name, v.description, v.category_id, v.supplier_id, v.unit || 'قطعة', v.purchase_price, v.purchase_price,
      v.sale_price, v.min_stock, v.reorder_qty, v.storage_location, v.active ? 1 : 0);
      const id = Number(res.lastInsertRowid);
      if (init.initial_qty > 0) {
        if (!v.active) throw bad('لا يمكن إضافة رصيد افتتاحي لمنتج موقوف');
        applyMovement(db, { type: 'OPENING', productId: id, warehouseId: init.initial_warehouse_id, qty: init.initial_qty,
          unitCost: v.purchase_price, reason: 'رصيد افتتاحي عند إنشاء المنتج', userId: ctx.user.id, refNo: db.nextNumber('OP'), docType: 'opening' });
        if (v.storage_location) db.run('UPDATE stock SET bin_location = ? WHERE product_id = ? AND warehouse_id = ?', v.storage_location, id, init.initial_warehouse_id);
      }
      audit(db, ctx, 'create', 'product', id, { ...v, initial_qty: init.initial_qty });
      return getProduct(db, id);
    });
  });

  r.put('/api/products/:id', { perm: 'products.write' }, (ctx) => {
    const { db } = ctx; const id = Number(ctx.params.id);
    if (['qty', 'quantity', 'stock', 'initial_qty'].some((k) => k in ctx.body)) {
      throw bad('لا يمكن تعديل الرصيد مباشرة. سجّل حركة مخزون (إدخال/إخراج/تسوية) بدلاً من ذلك');
    }
    const v = validate(ctx.body, productSchema);
    const version = Number(ctx.body.version);
    checkRefs(db, v);
    return db.tx(() => {
      const old = db.get('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL', id);
      if (!old) throw notFound('المنتج غير موجود');
      if (version && version !== old.version) throw conflict('تم تعديل هذا المنتج من مستخدم آخر. أعد تحميل الصفحة ثم حاول مجدداً');
      checkUnique(db, v, id);
      db.run(`UPDATE products SET sku=?, barcode=?, name=?, description=?, category_id=?, supplier_id=?, unit=?, purchase_price=?,
        avg_cost = CASE WHEN avg_cost = 0 THEN ? ELSE avg_cost END,
        sale_price=?, min_stock=?, reorder_qty=?, storage_location=?, active=?, version = version + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
      v.sku, v.barcode, v.name, v.description, v.category_id, v.supplier_id, v.unit || 'قطعة', v.purchase_price, v.purchase_price,
      v.sale_price, v.min_stock, v.reorder_qty, v.storage_location, v.active ? 1 : 0, id);
      const changes = {};
      for (const k of Object.keys(v)) {
        const ov = k === 'active' ? !!old[k] : old[k];
        if (String(ov ?? '') !== String(v[k] ?? '')) changes[k] = { from: ov, to: v[k] };
      }
      audit(db, ctx, 'update', 'product', id, changes);
      return getProduct(db, id);
    });
  });

  r.delete('/api/products/:id', { perm: 'products.delete' }, (ctx) => {
    const { db } = ctx; const id = Number(ctx.params.id);
    return db.tx(() => {
      const p = db.get('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL', id);
      if (!p) throw notFound('المنتج غير موجود');
      const qty = db.get('SELECT COALESCE(SUM(qty),0) q FROM stock WHERE product_id = ?', id).q;
      if (qty > 0) throw conflict(`لا يمكن حذف منتج له رصيد (${qty}). قم بإخراج الرصيد أو تسويته إلى صفر أولاً`);
      const used = db.get(`SELECT (SELECT COUNT(*) FROM movements WHERE product_id = ?) + (SELECT COUNT(*) FROM po_items WHERE product_id = ?)
        + (SELECT COUNT(*) FROM sale_items WHERE product_id = ?) n`, id, id, id).n;
      if (used > 0) {
        // keep history: soft delete
        db.run("UPDATE products SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), active = 0, version = version + 1 WHERE id = ?", id);
        audit(db, ctx, 'archive', 'product', id, { sku: p.sku, name: p.name });
        return { ok: true, archived: true };
      }
      db.run('DELETE FROM stock WHERE product_id = ?', id);
      db.run('DELETE FROM products WHERE id = ?', id);
      audit(db, ctx, 'delete', 'product', id, { sku: p.sku, name: p.name });
      return { ok: true, archived: false };
    });
  });

  r.post('/api/products/:id/image', { perm: 'products.write', bodyLimit: 4 * 1024 * 1024 }, (ctx) => {
    const { db } = ctx; const id = Number(ctx.params.id);
    if (!db.get('SELECT 1 FROM products WHERE id = ? AND deleted_at IS NULL', id)) throw notFound('المنتج غير موجود');
    const m = /^data:[^;]+;base64,(.+)$/s.exec(String(ctx.body.data || ''));
    if (!m) throw bad('صيغة الصورة غير صالحة');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > 2.5 * 1024 * 1024) throw bad('حجم الصورة يجب ألا يتجاوز 2.5 ميغابايت');
    const mime = sniffImage(buf);
    if (!mime) throw bad('نوع الصورة غير مدعوم (PNG أو JPG أو WEBP أو GIF فقط)');
    db.tx(() => {
      db.run('INSERT INTO product_images(product_id, mime, data) VALUES (?,?,?) ON CONFLICT(product_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at', id, mime, buf);
      db.run('UPDATE products SET has_image = 1, version = version + 1 WHERE id = ?', id);
    });
    audit(db, ctx, 'image_upload', 'product', id, { bytes: buf.length });
    return { ok: true };
  });
  r.delete('/api/products/:id/image', { perm: 'products.write' }, (ctx) => {
    ctx.db.tx(() => {
      ctx.db.run('DELETE FROM product_images WHERE product_id = ?', ctx.params.id);
      ctx.db.run('UPDATE products SET has_image = 0, version = version + 1 WHERE id = ?', ctx.params.id);
    });
    audit(ctx.db, ctx, 'image_delete', 'product', ctx.params.id);
    return { ok: true };
  });
  r.get('/api/products/:id/image', { perm: 'products.read' }, (ctx) => {
    const img = ctx.db.get('SELECT mime, data FROM product_images WHERE product_id = ?', ctx.params.id);
    if (!img) throw notFound('لا توجد صورة');
    ctx.res.writeHead(200, { 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=60', 'Content-Length': img.data.length });
    ctx.res.end(Buffer.from(img.data));
    return undefined;
  });

  /* ----- Warehouses ----- */
  const whSchema = {
    code: { type: 'string', required: true, maxLen: 20, pattern: /^[A-Za-z0-9\-_]+$/, patternMsg: 'رمز المستودع: حروف لاتينية وأرقام فقط', label: 'رمز المستودع' },
    name: { type: 'string', required: true, maxLen: 100, label: 'اسم المستودع' },
    location: { type: 'string', maxLen: 200, label: 'الموقع' },
    address: { type: 'string', maxLen: 300, label: 'العنوان' },
    manager: { type: 'string', maxLen: 100, label: 'المسؤول' },
    phone: { type: 'string', maxLen: 30, label: 'الهاتف' },
    active: { type: 'bool', default: true },
  };
  r.get('/api/warehouses', { perm: 'warehouses.read' }, ({ db }) => db.all(`SELECT w.*,
      COALESCE((SELECT COUNT(*) FROM stock s WHERE s.warehouse_id = w.id AND s.qty > 0),0) product_count,
      COALESCE((SELECT SUM(s.qty) FROM stock s WHERE s.warehouse_id = w.id),0) total_qty,
      COALESCE((SELECT ROUND(SUM(s.qty * CASE WHEN p.avg_cost > 0 THEN p.avg_cost ELSE p.purchase_price END),2) FROM stock s JOIN products p ON p.id = s.product_id WHERE s.warehouse_id = w.id),0) total_value
      FROM warehouses w ORDER BY w.active DESC, w.name`));
  r.post('/api/warehouses', { perm: 'warehouses.write' }, (ctx) => {
    const v = validate(ctx.body, whSchema);
    if (ctx.db.get('SELECT 1 FROM warehouses WHERE code = ? OR name = ?', v.code, v.name)) throw conflict('يوجد مستودع بنفس الرمز أو الاسم');
    const id = Number(ctx.db.run('INSERT INTO warehouses(code, name, location, address, manager, phone, active) VALUES (?,?,?,?,?,?,?)',
      v.code, v.name, v.location, v.address, v.manager, v.phone, v.active ? 1 : 0).lastInsertRowid);
    audit(ctx.db, ctx, 'create', 'warehouse', id, v);
    return { id, ...v };
  });
  r.put('/api/warehouses/:id', { perm: 'warehouses.write' }, (ctx) => {
    const v = validate(ctx.body, whSchema); const id = Number(ctx.params.id);
    if (ctx.db.get('SELECT 1 FROM warehouses WHERE (code = ? OR name = ?) AND id <> ?', v.code, v.name, id)) throw conflict('يوجد مستودع بنفس الرمز أو الاسم');
    if (!v.active) {
      const q = ctx.db.get('SELECT COALESCE(SUM(qty),0) q FROM stock WHERE warehouse_id = ?', id).q;
      if (q > 0) throw conflict('لا يمكن إيقاف مستودع يحتوي على رصيد. انقل المنتجات أولاً');
    }
    if (!ctx.db.run('UPDATE warehouses SET code=?, name=?, location=?, address=?, manager=?, phone=?, active=? WHERE id = ?',
      v.code, v.name, v.location, v.address, v.manager, v.phone, v.active ? 1 : 0, id).changes) throw notFound();
    audit(ctx.db, ctx, 'update', 'warehouse', id, v);
    return { ok: true };
  });
  r.delete('/api/warehouses/:id', { perm: 'warehouses.write' }, (ctx) => {
    const id = Number(ctx.params.id); const { db } = ctx;
    if (db.get('SELECT 1 FROM movements WHERE warehouse_id = ? LIMIT 1', id) || db.get('SELECT 1 FROM purchase_orders WHERE warehouse_id = ? LIMIT 1', id)) {
      throw conflict('لا يمكن حذف مستودع له حركات مسجلة. يمكنك إيقافه بدلاً من ذلك');
    }
    if (db.get('SELECT COUNT(*) n FROM warehouses').n <= 1) throw conflict('يجب أن يبقى مستودع واحد على الأقل');
    db.tx(() => { db.run('DELETE FROM stock WHERE warehouse_id = ?', id); if (!db.run('DELETE FROM warehouses WHERE id = ?', id).changes) throw notFound(); });
    audit(db, ctx, 'delete', 'warehouse', id);
    return { ok: true };
  });
  r.get('/api/warehouses/:id/stock', { perm: 'warehouses.read' }, ({ db, params, query }) => {
    const ps = [Number(params.id)]; let w = '';
    if (query.q) { w = " AND (p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\')"; ps.push(like(query.q), like(query.q)); }
    return db.all(`SELECT p.id, p.sku, p.name, p.unit, p.min_stock, s.qty, s.bin_location,
      ROUND(s.qty * CASE WHEN p.avg_cost > 0 THEN p.avg_cost ELSE p.purchase_price END, 2) value
      FROM stock s JOIN products p ON p.id = s.product_id WHERE s.warehouse_id = ? AND p.deleted_at IS NULL ${w} AND s.qty <> 0 ORDER BY p.name`, ...ps);
  });

  /* ----- Suppliers ----- */
  const supSchema = {
    name: { type: 'string', required: true, maxLen: 150, label: 'اسم المورد' },
    contact_person: { type: 'string', maxLen: 100, label: 'الشخص المسؤول' },
    phone: { type: 'string', maxLen: 30, pattern: /^[0-9+\-\s()]+$/, patternMsg: 'رقم الهاتف غير صالح', label: 'الهاتف' },
    email: { type: 'string', maxLen: 120, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, patternMsg: 'البريد الإلكتروني غير صالح', label: 'البريد' },
    address: { type: 'string', maxLen: 300, label: 'العنوان' },
    tax_no: { type: 'string', maxLen: 50, label: 'الرقم الضريبي' },
    notes: { type: 'string', maxLen: 1000, label: 'ملاحظات' },
    active: { type: 'bool', default: true },
  };
  r.get('/api/suppliers', { perm: 'suppliers.read' }, ({ db, query }) => {
    const ps = []; let w = '1=1';
    if (query.q) { w = "(s.name LIKE ? ESCAPE '\\' OR s.phone LIKE ? ESCAPE '\\' OR s.contact_person LIKE ? ESCAPE '\\')"; ps.push(like(query.q), like(query.q), like(query.q)); }
    return db.all(`SELECT s.*,
      COALESCE((SELECT SUM(total) FROM supplier_invoices i WHERE i.supplier_id = s.id),0) invoiced,
      COALESCE((SELECT SUM(paid) FROM supplier_invoices i WHERE i.supplier_id = s.id),0) paid,
      COALESCE((SELECT SUM(total - paid) FROM supplier_invoices i WHERE i.supplier_id = s.id),0) balance_due,
      (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) po_count,
      (SELECT COUNT(*) FROM products p WHERE p.supplier_id = s.id AND p.deleted_at IS NULL) product_count
      FROM suppliers s WHERE ${w} ORDER BY s.active DESC, s.name`, ...ps);
  });
  r.get('/api/suppliers/:id', { perm: 'suppliers.read' }, ({ db, params }) => {
    const s = db.get('SELECT * FROM suppliers WHERE id = ?', params.id);
    if (!s) throw notFound('المورد غير موجود');
    s.invoices = db.all('SELECT * FROM supplier_invoices WHERE supplier_id = ? ORDER BY invoice_date DESC, id DESC', s.id);
    s.payments = db.all('SELECT p.*, i.invoice_no FROM supplier_payments p LEFT JOIN supplier_invoices i ON i.id = p.invoice_id WHERE p.supplier_id = ? ORDER BY p.paid_at DESC, p.id DESC', s.id);
    s.orders = db.all('SELECT id, po_no, status, order_date, total FROM purchase_orders WHERE supplier_id = ? ORDER BY id DESC LIMIT 50', s.id);
    s.balance_due = round2(s.invoices.reduce((a, i) => a + i.total - i.paid, 0));
    return s;
  });
  r.post('/api/suppliers', { perm: 'suppliers.write' }, (ctx) => {
    const v = validate(ctx.body, supSchema);
    if (ctx.db.get('SELECT 1 FROM suppliers WHERE name = ?', v.name)) throw conflict('يوجد مورد بنفس الاسم');
    const id = Number(ctx.db.run('INSERT INTO suppliers(name, contact_person, phone, email, address, tax_no, notes, active) VALUES (?,?,?,?,?,?,?,?)',
      v.name, v.contact_person, v.phone, v.email, v.address, v.tax_no, v.notes, v.active ? 1 : 0).lastInsertRowid);
    audit(ctx.db, ctx, 'create', 'supplier', id, v);
    return { id, ...v };
  });
  r.put('/api/suppliers/:id', { perm: 'suppliers.write' }, (ctx) => {
    const v = validate(ctx.body, supSchema);
    if (ctx.db.get('SELECT 1 FROM suppliers WHERE name = ? AND id <> ?', v.name, ctx.params.id)) throw conflict('يوجد مورد بنفس الاسم');
    if (!ctx.db.run('UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, tax_no=?, notes=?, active=? WHERE id = ?',
      v.name, v.contact_person, v.phone, v.email, v.address, v.tax_no, v.notes, v.active ? 1 : 0, ctx.params.id).changes) throw notFound();
    audit(ctx.db, ctx, 'update', 'supplier', ctx.params.id, v);
    return { ok: true };
  });
  r.delete('/api/suppliers/:id', { perm: 'suppliers.write' }, (ctx) => {
    const id = Number(ctx.params.id); const { db } = ctx;
    if (db.get('SELECT 1 FROM purchase_orders WHERE supplier_id = ? UNION SELECT 1 FROM supplier_invoices WHERE supplier_id = ? UNION SELECT 1 FROM products WHERE supplier_id = ? LIMIT 1', id, id, id)) {
      throw conflict('لا يمكن حذف مورد مرتبط بمنتجات أو أوامر شراء أو فواتير. يمكنك إيقافه بدلاً من ذلك');
    }
    if (!db.run('DELETE FROM suppliers WHERE id = ?', id).changes) throw notFound();
    audit(db, ctx, 'delete', 'supplier', id);
    return { ok: true };
  });
}

module.exports = { register, productQuery, STATUS_SQL };
