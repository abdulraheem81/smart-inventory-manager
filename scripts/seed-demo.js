#!/usr/bin/env node
'use strict';
/**
 * Loads realistic demo data (for demos / trials). Refuses to run on a database that already has products.
 *   npm run seed                 → seeds ./data/inventory.db (or DB_PATH)
 * Every stock change goes through the inventory engine, so the ledger stays consistent.
 */
const path = require('node:path');
process.removeAllListeners('warning');
const { Database } = require('../server/db');
const auth = require('../server/auth');
const { applyMovement } = require('../server/inventory');

const DB_PATH = path.resolve(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'inventory.db'));
const db = new Database(DB_PATH);
if (db.get('SELECT COUNT(*) n FROM products').n > 0) { console.error('قاعدة البيانات تحتوي على منتجات بالفعل — لن يتم إدخال بيانات تجريبية.'); process.exit(1); }

let rnd = 42; const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
const pick = (a) => a[Math.floor(rand() * a.length)];
const daysAgoIso = (d, h = 10) => { const t = new Date(Date.now() - d * 86400000); t.setUTCHours(h, Math.floor(rand() * 60), 0, 0); return t.toISOString(); };

db.tx(() => {
  if (!db.get('SELECT COUNT(*) n FROM users').n) {
    auth.createUser(db, { username: 'admin', full_name: 'مدير النظام', password: 'Admin1234', role: 'admin', must_change_password: 1 });
    console.log('تم إنشاء المستخدم admin / Admin1234 (سيُطلب تغييرها عند الدخول)');
  }
  const users = { admin: db.get("SELECT id FROM users WHERE role = 'admin' ORDER BY id").id };
  for (const [u, n, r] of [['manager', 'سارة القحطاني', 'manager'], ['store', 'خالد العتيبي', 'storekeeper'], ['sales', 'نورة الشهري', 'sales'], ['viewer', 'محاسب خارجي', 'viewer']]) {
    if (!db.get('SELECT 1 FROM users WHERE username = ?', u)) auth.createUser(db, { username: u, full_name: n, password: 'Demo1234', role: r, must_change_password: 0 });
    users[u] = db.get('SELECT id FROM users WHERE username = ?', u).id;
  }
  db.run("INSERT OR IGNORE INTO warehouses(code, name, location, manager) VALUES ('MAIN','المستودع الرئيسي','الرياض - السلي','خالد العتيبي')");
  db.run("INSERT OR IGNORE INTO warehouses(code, name, location, manager) VALUES ('JED','فرع جدة','جدة - حي الصفا','ماجد الحربي')");
  db.run("INSERT OR IGNORE INTO warehouses(code, name, location, manager) VALUES ('DMM','فرع الدمام','الدمام - الحي الصناعي','فهد الدوسري')");
  const wh = Object.fromEntries(db.all('SELECT id, code FROM warehouses').map((w) => [w.code, w.id]));
  const main = wh.MAIN || db.get('SELECT id FROM warehouses ORDER BY id').id;

  const cats = ['إلكترونيات', 'أدوات مكتبية', 'مواد تنظيف', 'أغذية ومشروبات', 'عدد وأدوات', 'مستلزمات تغليف'];
  for (const c of cats) db.run('INSERT OR IGNORE INTO categories(name) VALUES (?)', c);
  const cat = Object.fromEntries(db.all('SELECT id, name FROM categories').map((c) => [c.name, c.id]));
  const sups = [
    ['شركة التقنية المتقدمة', 'أحمد سالم', '0551234567', 'sales@advtech.sa'], ['مؤسسة الورق الذهبي', 'محمد علي', '0559876543', 'info@goldpaper.sa'],
    ['النظافة المثالية للتجارة', 'عبدالله فهد', '0503334444', 'orders@idealclean.sa'], ['مصنع الخليج للأغذية', 'ياسر حمد', '0115556666', 'b2b@gulffood.sa'],
    ['الأدوات الحديثة', 'سامي ناصر', '0537778888', 'contact@moderntools.sa'],
  ];
  for (const [n, c, p, e] of sups) db.run('INSERT OR IGNORE INTO suppliers(name, contact_person, phone, email, address) VALUES (?,?,?,?,?)', n, c, p, e, 'المملكة العربية السعودية');
  const sup = db.all('SELECT id, name FROM suppliers');
  const products = [
    ['سماعة لاسلكية بلوتوث', 'ELC-001', 'إلكترونيات', 0, 85, 149, 10], ['شاحن سريع 25 واط', 'ELC-002', 'إلكترونيات', 0, 35, 69, 20], ['كيبل USB-C متين 1م', 'ELC-003', 'إلكترونيات', 0, 9, 25, 50],
    ['ماوس لاسلكي', 'ELC-004', 'إلكترونيات', 0, 28, 55, 15], ['لوحة مفاتيح عربي/إنجليزي', 'ELC-005', 'إلكترونيات', 0, 60, 110, 10], ['بطارية متنقلة 10000mAh', 'ELC-006', 'إلكترونيات', 0, 55, 99, 12],
    ['ورق طباعة A4 (رزمة)', 'OFF-001', 'أدوات مكتبية', 1, 14, 22, 100], ['أقلام حبر أزرق (علبة 12)', 'OFF-002', 'أدوات مكتبية', 1, 8, 15, 40], ['دباسة مكتبية كبيرة', 'OFF-003', 'أدوات مكتبية', 1, 18, 32, 10],
    ['ملفات بلاستيك (حزمة 10)', 'OFF-004', 'أدوات مكتبية', 1, 12, 20, 30], ['آلة حاسبة مكتبية', 'OFF-005', 'أدوات مكتبية', 1, 25, 45, 8],
    ['معقم أسطح 1 لتر', 'CLN-001', 'مواد تنظيف', 2, 7, 13, 60], ['منظف أرضيات 4 لتر', 'CLN-002', 'مواد تنظيف', 2, 16, 28, 30], ['مناديل ورقية (كرتون)', 'CLN-003', 'مواد تنظيف', 2, 30, 48, 25],
    ['قفازات نيتريل (علبة 100)', 'CLN-004', 'مواد تنظيف', 2, 19, 35, 20],
    ['مياه معدنية 330مل (كرتون 40)', 'FD-001', 'أغذية ومشروبات', 3, 11, 18, 80], ['قهوة عربية 500 جم', 'FD-002', 'أغذية ومشروبات', 3, 32, 55, 20], ['تمر سكري فاخر 1 كجم', 'FD-003', 'أغذية ومشروبات', 3, 28, 49, 25],
    ['شاي أسود 100 كيس', 'FD-004', 'أغذية ومشروبات', 3, 9, 17, 40],
    ['مفك براغي متعدد الرؤوس', 'TL-001', 'عدد وأدوات', 4, 22, 45, 10], ['شريط قياس 5م', 'TL-002', 'عدد وأدوات', 4, 9, 19, 15], ['مثقاب كهربائي 600 واط', 'TL-003', 'عدد وأدوات', 4, 145, 239, 4],
    ['شريط لاصق شفاف (6 لفات)', 'PK-001', 'مستلزمات تغليف', 1, 10, 18, 40], ['كراتين شحن متوسطة (25)', 'PK-002', 'مستلزمات تغليف', 1, 35, 60, 15], ['غلاف فقاعي 50م', 'PK-003', 'مستلزمات تغليف', 1, 40, 70, 6],
  ];
  const pid = {};
  products.forEach(([name, sku, c, s, cost, price, min], i) => {
    const r = db.run(`INSERT INTO products(sku, barcode, name, category_id, supplier_id, purchase_price, avg_cost, sale_price, min_stock, reorder_qty, storage_location, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, sku, '628' + String(1000000000 + i * 7919).slice(0, 10), name, cat[c], sup[s].id, cost, cost, price, min, min * 3,
    `ممر ${'ABCDE'[i % 5]} - رف ${1 + (i % 6)}`, daysAgoIso(120));
    pid[sku] = Number(r.lastInsertRowid);
  });

  // Opening balances 120 days ago
  let n = 0; const ref = (p) => `${p}-DEMO-${String(++n).padStart(5, '0')}`;
  products.forEach(([, sku, , , cost, , min]) => {
    applyMovement(db, { type: 'OPENING', productId: pid[sku], warehouseId: main, qty: min * 4 + Math.floor(rand() * min * 3), unitCost: cost, reason: 'رصيد افتتاحي', userId: users.admin, refNo: ref('OP'), createdAt: daysAgoIso(120) });
  });
  // Stagnant items: no sales at all
  const stagnant = new Set(['TL-003', 'PK-003', 'OFF-005']);
  // Branch transfers
  for (const sku of ['ELC-001', 'ELC-002', 'FD-001', 'CLN-001', 'OFF-001']) {
    for (const code of ['JED', 'DMM']) {
      if (!wh[code]) continue;
      const r = ref('TR'); const at = daysAgoIso(100);
      applyMovement(db, { type: 'TRANSFER_OUT', productId: pid[sku], warehouseId: main, qty: 10, reason: 'تزويد الفرع', userId: users.store, refNo: r, counterpartWarehouseId: wh[code], docType: 'transfer', createdAt: at });
      applyMovement(db, { type: 'TRANSFER_IN', productId: pid[sku], warehouseId: wh[code], qty: 10, reason: 'تزويد الفرع', userId: users.store, refNo: r, counterpartWarehouseId: main, docType: 'transfer', createdAt: at });
    }
  }
  // Daily sales over the last 90 days
  const sellable = products.filter(([, sku]) => !stagnant.has(sku));
  for (let d = 90; d >= 0; d--) {
    const count = 1 + Math.floor(rand() * 4);
    for (let k = 0; k < count; k++) {
      const lines = [];
      const nItems = 1 + Math.floor(rand() * 3);
      for (let j = 0; j < nItems; j++) {
        const [, sku, , , , price, min] = pick(sellable);
        if (lines.some((l) => l.sku === sku)) continue;
        const avail = db.get('SELECT qty FROM stock WHERE product_id = ? AND warehouse_id = ?', pid[sku], main)?.qty || 0;
        const q = Math.min(avail, 1 + Math.floor(rand() * Math.max(2, min / 4)));
        if (q > 0) lines.push({ sku, q, price });
      }
      if (!lines.length) continue;
      const at = daysAgoIso(d, 7 + Math.floor(rand() * 10));
      const saleNo = db.nextNumber('SO');
      let sub = 0; let cost = 0;
      const rows = lines.map((l) => { const p = db.get('SELECT avg_cost FROM products WHERE id = ?', pid[l.sku]); sub += l.q * l.price; cost += l.q * p.avg_cost; return { ...l, cost: p.avg_cost }; });
      const sid = Number(db.run('INSERT INTO sales(sale_no, warehouse_id, customer_name, subtotal, discount, total, cost_total, user_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        saleNo, main, pick(['', 'مؤسسة النخبة', 'شركة الريان', 'عميل نقدي', 'مكتب الأفق']), sub, 0, sub, cost, users.sales, at).lastInsertRowid);
      for (const l of rows) {
        db.run('INSERT INTO sale_items(sale_id, product_id, qty, unit_price, unit_cost) VALUES (?,?,?,?,?)', sid, pid[l.sku], l.q, l.price, l.cost);
        applyMovement(db, { type: 'SALE', productId: pid[l.sku], warehouseId: main, qty: l.q, unitPrice: l.price, unitCost: l.cost, reason: `فاتورة بيع ${saleNo}`, userId: users.sales, refNo: saleNo, docType: 'sale', docId: sid, createdAt: at });
      }
    }
    // weekly restock of fast movers via purchase orders
    if (d % 14 === 7) {
      const low = db.all(`SELECT p.id, p.purchase_price, p.reorder_qty, p.supplier_id, s.qty FROM products p JOIN stock s ON s.product_id = p.id AND s.warehouse_id = ?
        WHERE s.qty <= p.min_stock * 1.5`, main);
      const bySup = {};
      for (const p of low) (bySup[p.supplier_id] ||= []).push(p);
      for (const [sid, items] of Object.entries(bySup)) {
        const poNo = db.nextNumber('PO');
        const total = items.reduce((a, p) => a + p.reorder_qty * p.purchase_price, 0);
        const date = daysAgoIso(d + 3).slice(0, 10);
        const poId = Number(db.run("INSERT INTO purchase_orders(po_no, supplier_id, warehouse_id, status, order_date, expected_date, total, user_id, created_at) VALUES (?,?,?,'received',?,?,?,?,?)",
          poNo, Number(sid), main, date, daysAgoIso(d).slice(0, 10), total, users.manager, daysAgoIso(d + 3)).lastInsertRowid);
        for (const p of items) {
          db.run('INSERT INTO po_items(po_id, product_id, qty_ordered, qty_received, unit_cost) VALUES (?,?,?,?,?)', poId, p.id, p.reorder_qty, p.reorder_qty, p.purchase_price);
          applyMovement(db, { type: 'PURCHASE', productId: p.id, warehouseId: main, qty: p.reorder_qty, unitCost: p.purchase_price, reason: `استلام أمر شراء ${poNo}`, userId: users.store, refNo: ref('GRN'), docType: 'purchase', docId: poId, createdAt: daysAgoIso(d) });
        }
        const invId = Number(db.run('INSERT INTO supplier_invoices(invoice_no, supplier_id, po_id, invoice_date, due_date, total, paid, user_id) VALUES (?,?,?,?,?,?,?,?)',
          'INV-' + poNo.slice(-5), Number(sid), poId, daysAgoIso(d).slice(0, 10), daysAgoIso(d - 30).slice(0, 10), total, 0, users.manager).lastInsertRowid);
        if (d > 30) {
          db.run("INSERT INTO supplier_payments(supplier_id, invoice_id, amount, method, paid_at, user_id) VALUES (?,?,?,'bank',?,?)", Number(sid), invId, total, daysAgoIso(d - 20).slice(0, 10), users.manager);
          db.run('UPDATE supplier_invoices SET paid = total WHERE id = ?', invId);
        } else if (d > 10) {
          db.run("INSERT INTO supplier_payments(supplier_id, invoice_id, amount, method, paid_at, user_id) VALUES (?,?,?,'cash',?,?)", Number(sid), invId, Math.round(total / 2), daysAgoIso(d - 5).slice(0, 10), users.manager);
          db.run('UPDATE supplier_invoices SET paid = ? WHERE id = ?', Math.round(total / 2), invId);
        }
      }
    }
  }
  // An open purchase order awaiting delivery
  const poNo = db.nextNumber('PO');
  const poId = Number(db.run("INSERT INTO purchase_orders(po_no, supplier_id, warehouse_id, status, order_date, expected_date, total, notes, user_id) VALUES (?,?,?,'ordered',?,?,?,?,?)",
    poNo, sup[0].id, main, daysAgoIso(2).slice(0, 10), daysAgoIso(-5).slice(0, 10), 50 * 85 + 100 * 35, 'طلب تعزيز مخزون الإلكترونيات', users.manager).lastInsertRowid);
  db.run('INSERT INTO po_items(po_id, product_id, qty_ordered, unit_cost) VALUES (?,?,?,?), (?,?,?,?)', poId, pid['ELC-001'], 50, 85, poId, pid['ELC-002'], 100, 35);
  // Some damage + adjustments
  applyMovement(db, { type: 'OUT', productId: pid['FD-001'], warehouseId: main, qty: 3, reason: 'تالف أثناء النقل', userId: users.store, refNo: ref('OUT'), createdAt: daysAgoIso(12) });
  const cur = db.get('SELECT qty FROM stock WHERE product_id = ? AND warehouse_id = ?', pid['OFF-002'], main).qty;
  if (cur > 2) applyMovement(db, { type: 'ADJUST', productId: pid['OFF-002'], warehouseId: main, qty: -2, reason: 'جرد شهري - نقص', userId: users.store, refNo: ref('ADJ'), createdAt: daysAgoIso(5) });
  // make one product run out
  const q = db.get('SELECT qty FROM stock WHERE product_id = ? AND warehouse_id = ?', pid['ELC-005'], main).qty;
  if (q > 0) applyMovement(db, { type: 'OUT', productId: pid['ELC-005'], warehouseId: main, qty: q, reason: 'سحب دفعة معيبة', userId: users.store, refNo: ref('OUT'), createdAt: daysAgoIso(1) });
  // a few items close to their reorder point (min_stock is a setting, not a balance change)
  for (const sku of ['ELC-001', 'CLN-004', 'OFF-003']) {
    const t = db.get('SELECT SUM(qty) q FROM stock WHERE product_id = ?', pid[sku]).q;
    db.run('UPDATE products SET min_stock = ? WHERE id = ?', Math.ceil(t * 1.3), pid[sku]);
  }
  db.run("UPDATE settings SET value = 'مؤسسة المخزون الذكي التجارية' WHERE key = 'company_name'");
});
const counts = db.get('SELECT (SELECT COUNT(*) FROM products) p, (SELECT COUNT(*) FROM movements) m, (SELECT COUNT(*) FROM sales) s');
console.log(`تم إدخال البيانات التجريبية: ${counts.p} منتج، ${counts.m} حركة، ${counts.s} فاتورة بيع.`);
console.log('مستخدمون تجريبيون (كلمة المرور Demo1234): manager, store, sales, viewer');
db.close();
