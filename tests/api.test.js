'use strict';
/* Integration tests: run with `npm test` (node --test). Each suite uses a fresh temporary database. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Database } = require('../server/db');
const { createApp } = require('../server/app');
const auth = require('../server/auth');
const { verifyLedger } = require('../server/inventory');

const silent = { error() {}, log() {} };

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-test-'));
  const db = new Database(path.join(dir, 'test.db'));
  auth.createUser(db, { username: 'admin', full_name: 'Admin', password: 'Admin12345', role: 'admin', must_change_password: 0 });
  db.run("INSERT INTO warehouses(code, name) VALUES ('MAIN','الرئيسي'), ('B','الفرع')");
  const { server } = createApp({ db, logger: silent, loginLimit: 1000, apiLimit: 100000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = await login(base, 'admin', 'Admin12345');
  return { db, server, base, client, dir, close: () => new Promise((r) => server.close(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); })) };
}

async function login(base, username, password) {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const body = await res.json();
  if (res.status !== 200) return { status: res.status, body };
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const call = async (method, url, data, extraHeaders = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: { cookie, 'x-csrf-token': body.csrf, ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
  };
  return { status: 200, user: body.user, csrf: body.csrf, cookie, call,
    get: (u) => call('GET', u), post: (u, d, h) => call('POST', u, d ?? {}, h), put: (u, d) => call('PUT', u, d), del: (u) => call('DELETE', u) };
}

const product = (over = {}) => ({ name: 'منتج تجريبي', sku: 'SKU-' + Math.random().toString(36).slice(2, 8), purchase_price: 10, sale_price: 15, min_stock: 5, ...over });
const qtyOf = async (c, id) => (await c.get('/api/products/' + id)).body;

test('authentication & security', async (t) => {
  const env = await setup();
  t.after(env.close);
  await t.test('rejects wrong password with generic message', async () => {
    const r = await login(env.base, 'admin', 'wrong');
    assert.equal(r.status, 401);
  });
  await t.test('unauthenticated API access is denied', async () => {
    const r = await fetch(env.base + '/api/products');
    assert.equal(r.status, 401);
  });
  await t.test('CSRF token required for writes', async () => {
    const r = await fetch(env.base + '/api/categories', { method: 'POST', headers: { cookie: env.client.cookie, 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
    assert.equal(r.status, 403);
  });
  await t.test('session cookie is HttpOnly + SameSite', async () => {
    const res = await fetch(env.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin12345' }) });
    const c = res.headers.get('set-cookie');
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/);
  });
  await t.test('role permissions enforced (viewer cannot write, cannot see users)', async () => {
    const created = await env.client.post('/api/users', { username: 'viewer1', full_name: 'Viewer', password: 'Viewer1234', role: 'viewer' });
    assert.equal(created.status, 200);
    env.db.run('UPDATE users SET must_change_password = 0 WHERE username = ?', 'viewer1');
    const v = await login(env.base, 'viewer1', 'Viewer1234');
    assert.equal((await v.post('/api/products', product())).status, 403);
    assert.equal((await v.get('/api/users')).status, 403);
    assert.equal((await v.get('/api/products')).status, 200);
    // viewer cannot see financial columns
    const rep = await v.get('/api/reports/inventory');
    assert.ok(!rep.body.columns.some((c) => c.key === 'value'));
  });
  await t.test('must change password on first login', async () => {
    await env.client.post('/api/users', { username: 'newbie', full_name: 'New', password: 'Newbie1234', role: 'storekeeper' });
    const n = await login(env.base, 'newbie', 'Newbie1234');
    assert.equal((await n.get('/api/products')).status, 428);
    assert.equal((await n.post('/api/auth/change-password', { current_password: 'Newbie1234', new_password: 'Changed123' })).status, 200);
    assert.equal((await n.get('/api/products')).status, 200);
  });
  await t.test('account locks after repeated failures', async () => {
    await env.client.post('/api/users', { username: 'locky', full_name: 'L', password: 'Locky12345', role: 'viewer' });
    for (let i = 0; i < 5; i++) await login(env.base, 'locky', 'bad-password');
    const r = await login(env.base, 'locky', 'Locky12345');
    assert.equal(r.status, 423);
  });
  await t.test('weak password rejected', async () => {
    const r = await env.client.post('/api/users', { username: 'weak', full_name: 'W', password: '123', role: 'viewer' });
    assert.equal(r.status, 400);
  });
});

test('products CRUD & validation', async (t) => {
  const env = await setup(); const c = env.client;
  t.after(env.close);
  let id;
  await t.test('create product with opening balance', async () => {
    const r = await c.post('/api/products', product({ sku: 'P-001', barcode: '6281000000011', initial_qty: 20, initial_warehouse_id: 1 }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    id = r.body.id;
    assert.equal(r.body.qty, 20);
    assert.equal(r.body.recent_movements[0].type, 'OPENING');
  });
  await t.test('duplicate SKU rejected (case-insensitive)', async () => {
    const r = await c.post('/api/products', product({ sku: 'p-001' }));
    assert.equal(r.status, 409);
  });
  await t.test('duplicate barcode rejected', async () => {
    const r = await c.post('/api/products', product({ barcode: '6281000000011' }));
    assert.equal(r.status, 409);
  });
  await t.test('validation errors', async () => {
    assert.equal((await c.post('/api/products', { sku: 'X1' })).status, 400); // no name
    assert.equal((await c.post('/api/products', product({ purchase_price: -5 }))).status, 400);
    assert.equal((await c.post('/api/products', product({ sku: 'has space' }))).status, 400);
    assert.equal((await c.post('/api/products', product({ sale_price: 'abc' }))).status, 400);
  });
  await t.test('cannot set quantity directly on create or update', async () => {
    assert.equal((await c.post('/api/products', product({ qty: 100 }))).status, 400);
    const p = await qtyOf(c, id);
    const r = await c.put('/api/products/' + id, { ...p, qty: 999 });
    assert.equal(r.status, 400);
    assert.equal((await qtyOf(c, id)).qty, 20);
  });
  await t.test('update product & optimistic locking', async () => {
    const { qty, stock, recent_movements, ...p } = await qtyOf(c, id);
    const r = await c.put('/api/products/' + id, { ...p, name: 'اسم معدل', sale_price: 18 });
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'اسم معدل');
    const stale = await c.put('/api/products/' + id, { ...p, name: 'تعديل قديم' }); // old version
    assert.equal(stale.status, 409);
  });
  await t.test('search and filter', async () => {
    await c.post('/api/products', product({ sku: 'FIND-ME', name: 'قلم أزرق' }));
    const r = await c.get('/api/products?q=' + encodeURIComponent('قلم'));
    assert.equal(r.body.total, 1);
    const out = await c.get('/api/products?status=out');
    assert.ok(out.body.rows.every((x) => x.qty <= 0));
  });
  await t.test('cannot delete product with stock; can after stock removed (archived)', async () => {
    assert.equal((await c.del('/api/products/' + id)).status, 409);
    await c.post('/api/stock/movements', { type: 'OUT', warehouse_id: 1, reason: 'تالف', items: [{ product_id: id, qty: 20 }] });
    const r = await c.del('/api/products/' + id);
    assert.equal(r.status, 200);
    assert.equal(r.body.archived, true);
    assert.equal((await c.get('/api/products/' + id)).status, 404);
  });
  await t.test('product without history is hard-deleted', async () => {
    const p = await c.post('/api/products', product());
    const r = await c.del('/api/products/' + p.body.id);
    assert.equal(r.body.archived, false);
  });
  await t.test('image upload validates content', async () => {
    const p = await c.post('/api/products', product());
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ffbf1e000502027fdf6b4b0000000049454e44ae426082', 'hex').toString('base64');
    assert.equal((await c.post(`/api/products/${p.body.id}/image`, { data: png })).status, 200);
    const bad = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
    assert.equal((await c.post(`/api/products/${p.body.id}/image`, { data: bad })).status, 400);
    const img = await c.get(`/api/products/${p.body.id}/image`);
    assert.equal(img.headers.get('content-type'), 'image/png');
  });
});

test('stock movements, negatives, transfers, adjustments', async (t) => {
  const env = await setup(); const c = env.client;
  t.after(env.close);
  const p = (await c.post('/api/products', product({ sku: 'MV-1' }))).body;
  await t.test('stock in', async () => {
    const r = await c.post('/api/stock/movements', { type: 'IN', warehouse_id: 1, reason: 'توريد', items: [{ product_id: p.id, qty: 50, unit_cost: 12 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.movements[0].qty_after, 50);
    const prod = await qtyOf(c, p.id);
    assert.equal(prod.avg_cost, 12); // weighted average cost updated
  });
  await t.test('stock out', async () => {
    const r = await c.post('/api/stock/movements', { type: 'OUT', warehouse_id: 1, reason: 'استهلاك داخلي', items: [{ product_id: p.id, qty: 8 }] });
    assert.equal(r.status, 200);
    assert.equal((await qtyOf(c, p.id)).qty, 42);
  });
  await t.test('negative stock is refused and nothing changes', async () => {
    const r = await c.post('/api/stock/movements', { type: 'OUT', warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, qty: 43 }] });
    assert.equal(r.status, 409);
    assert.equal((await qtyOf(c, p.id)).qty, 42);
  });
  await t.test('multi-line operation is all-or-nothing', async () => {
    const p2 = (await c.post('/api/products', product({ sku: 'MV-2', initial_qty: 5, initial_warehouse_id: 1 }))).body;
    const r = await c.post('/api/stock/movements', { type: 'OUT', warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, qty: 2 }, { product_id: p2.id, qty: 6 }] });
    assert.equal(r.status, 409);
    assert.equal((await qtyOf(c, p.id)).qty, 42); // first line rolled back
    assert.equal((await qtyOf(c, p2.id)).qty, 5);
  });
  await t.test('reason is mandatory; zero/negative qty rejected', async () => {
    assert.equal((await c.post('/api/stock/movements', { type: 'IN', warehouse_id: 1, reason: '', items: [{ product_id: p.id, qty: 1 }] })).status, 400);
    assert.equal((await c.post('/api/stock/movements', { type: 'IN', warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, qty: 0 }] })).status, 400);
    assert.equal((await c.post('/api/stock/movements', { type: 'IN', warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, qty: -3 }] })).status, 400);
  });
  await t.test('transfer between warehouses', async () => {
    const r = await c.post('/api/stock/transfer', { from_warehouse_id: 1, to_warehouse_id: 2, reason: 'تزويد الفرع', items: [{ product_id: p.id, qty: 12 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const prod = await qtyOf(c, p.id);
    assert.equal(prod.stock.find((s) => s.warehouse_id === 1).qty, 30);
    assert.equal(prod.stock.find((s) => s.warehouse_id === 2).qty, 12);
    assert.equal(prod.qty, 42); // total unchanged
    assert.equal((await c.post('/api/stock/transfer', { from_warehouse_id: 2, to_warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, qty: 13 }] })).status, 409);
    assert.equal((await c.post('/api/stock/transfer', { from_warehouse_id: 1, to_warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, qty: 1 }] })).status, 400);
  });
  await t.test('adjustment (stock count)', async () => {
    const r = await c.post('/api/stock/adjust', { warehouse_id: 1, reason: 'جرد شهري', items: [{ product_id: p.id, counted_qty: 27 }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.adjustments[0].movements[0].qty_change, -3);
    assert.equal((await qtyOf(c, p.id)).stock.find((s) => s.warehouse_id === 1).qty, 27);
    assert.equal((await c.post('/api/stock/adjust', { warehouse_id: 1, reason: 'x', items: [{ product_id: p.id, counted_qty: -1 }] })).status, 400);
  });
  await t.test('movement ledger is immutable at DB level', () => {
    assert.throws(() => env.db.run('UPDATE movements SET qty_change = 1000'), /immutable/);
    assert.throws(() => env.db.run('DELETE FROM movements'), /immutable/);
  });
  await t.test('DB CHECK blocks negative balance even if app logic bypassed', () => {
    assert.throws(() => env.db.run('UPDATE stock SET qty = -1 WHERE product_id = ?', p.id), /CHECK/);
  });
  await t.test('idempotency key prevents double submission', async () => {
    const body = { type: 'IN', warehouse_id: 1, reason: 'نقرة مزدوجة', items: [{ product_id: p.id, qty: 5 }] };
    const h = { 'Idempotency-Key': 'abc-123' };
    const a = await c.post('/api/stock/movements', body, h);
    const b = await c.post('/api/stock/movements', body, h);
    assert.equal(a.body.ref_no, b.body.ref_no);
    assert.equal((await qtyOf(c, p.id)).stock.find((s) => s.warehouse_id === 1).qty, 32);
  });
  await t.test('ledger equals balances', () => assert.deepEqual(verifyLedger(env.db), []));
});

test('concurrent operations never produce wrong balances', async (t) => {
  const env = await setup(); const c = env.client;
  t.after(env.close);
  const p = (await c.post('/api/products', product({ sku: 'CC-1', initial_qty: 100, initial_warehouse_id: 1 }))).body;
  // 60 parallel requests each taking 3 units: exactly 33 can succeed (99 units), the rest must fail.
  const results = await Promise.all(Array.from({ length: 60 }, () => c.post('/api/sales', { warehouse_id: 1, items: [{ product_id: p.id, qty: 3 }] })));
  const ok = results.filter((r) => r.status === 200).length;
  const refused = results.filter((r) => r.status === 409).length;
  assert.equal(ok, 33);
  assert.equal(refused, 27);
  const prod = await qtyOf(c, p.id);
  assert.equal(prod.qty, 1);
  assert.deepEqual(verifyLedger(env.db), []);
  // mixed parallel in/out/transfer
  await Promise.all([
    ...Array.from({ length: 20 }, () => c.post('/api/stock/movements', { type: 'IN', warehouse_id: 1, reason: 'in', items: [{ product_id: p.id, qty: 2 }] })),
    ...Array.from({ length: 20 }, () => c.post('/api/stock/transfer', { from_warehouse_id: 1, to_warehouse_id: 2, reason: 't', items: [{ product_id: p.id, qty: 1 }] })),
  ]);
  const after = await qtyOf(c, p.id);
  assert.equal(after.qty, 41);
  assert.ok(after.stock.every((s) => s.qty >= 0));
  assert.deepEqual(verifyLedger(env.db), []);
});

test('sales & purchases reflect correctly on stock', async (t) => {
  const env = await setup(); const c = env.client;
  t.after(env.close);
  const sup = (await c.post('/api/suppliers', { name: 'مورد أ', phone: '0500000000', email: 'a@b.co' })).body;
  const p = (await c.post('/api/products', product({ sku: 'SP-1', purchase_price: 10, sale_price: 20, supplier_id: sup.id }))).body;
  let po;
  await t.test('purchase order → partial receive → full receive', async () => {
    po = (await c.post('/api/purchase-orders', { supplier_id: sup.id, warehouse_id: 1, order_date: '2026-01-01', status: 'ordered', items: [{ product_id: p.id, qty_ordered: 100, unit_cost: 10 }] })).body;
    assert.equal(po.total, 1000);
    assert.equal((await qtyOf(c, p.id)).qty, 0); // ordering does not change stock
    let r = await c.post(`/api/purchase-orders/${po.id}/receive`, { items: [{ po_item_id: po.items[0].id, qty: 40 }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.po.status, 'partial');
    assert.equal((await qtyOf(c, p.id)).qty, 40);
    r = await c.post(`/api/purchase-orders/${po.id}/receive`, { items: [{ po_item_id: po.items[0].id, qty: 61 }] });
    assert.equal(r.status, 409); // over-receipt
    r = await c.post(`/api/purchase-orders/${po.id}/receive`, { items: [{ po_item_id: po.items[0].id, qty: 60 }] });
    assert.equal(r.body.po.status, 'received');
    assert.equal((await qtyOf(c, p.id)).qty, 100);
    assert.equal((await c.post(`/api/purchase-orders/${po.id}/status`, { status: 'cancelled' })).status, 409);
  });
  await t.test('invoice & payments with balance tracking', async () => {
    const inv = (await c.post('/api/invoices', { invoice_no: 'INV-1', supplier_id: sup.id, po_id: po.id, invoice_date: '2026-01-02', due_date: '2026-02-01', total: 1000 })).body;
    assert.equal((await c.post('/api/invoices', { invoice_no: 'INV-1', supplier_id: sup.id, invoice_date: '2026-01-02', total: 5 })).status, 409);
    assert.equal((await c.post('/api/payments', { invoice_id: inv.id, amount: 400, paid_at: '2026-01-10' })).status, 200);
    assert.equal((await c.post('/api/payments', { invoice_id: inv.id, amount: 700, paid_at: '2026-01-11' })).status, 409); // overpay
    const s = (await c.get('/api/suppliers/' + sup.id)).body;
    assert.equal(s.balance_due, 600);
  });
  let sale;
  await t.test('sale reduces stock and records revenue/cost', async () => {
    const r = await c.post('/api/sales', { warehouse_id: 1, customer_name: 'عميل', discount: 10, items: [{ product_id: p.id, qty: 30 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    sale = r.body;
    assert.equal(sale.subtotal, 600); assert.equal(sale.total, 590); assert.equal(sale.cost_total, 300);
    assert.equal((await qtyOf(c, p.id)).qty, 70);
    const over = await c.post('/api/sales', { warehouse_id: 1, items: [{ product_id: p.id, qty: 71 }] });
    assert.equal(over.status, 409);
    assert.equal((await qtyOf(c, p.id)).qty, 70);
    assert.equal((await c.get('/api/sales?limit=50')).body.total, 1); // failed sale left no record
  });
  await t.test('customer return adds stock back, cannot exceed sold qty', async () => {
    let r = await c.post(`/api/sales/${sale.id}/return`, { reason: 'عيب مصنعي', items: [{ sale_item_id: sale.items[0].id, qty: 5 }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.sale.status, 'partially_returned');
    assert.equal((await qtyOf(c, p.id)).qty, 75);
    r = await c.post(`/api/sales/${sale.id}/return`, { reason: 'x', items: [{ sale_item_id: sale.items[0].id, qty: 26 }] });
    assert.equal(r.status, 409);
  });
  await t.test('return to supplier reduces stock', async () => {
    const r = await c.post('/api/stock/movements', { type: 'RETURN_OUT', warehouse_id: 1, reason: 'مرتجع لمورد', items: [{ product_id: p.id, qty: 5 }] });
    assert.equal(r.status, 200);
    assert.equal((await qtyOf(c, p.id)).qty, 70);
  });
  await t.test('reports, alerts & excel export', async () => {
    const sales = (await c.get('/api/reports/sales?from=2000-01-01')).body;
    const row = sales.rows.find((x) => x.sku === 'SP-1');
    assert.equal(row.net_qty, 25); assert.equal(row.revenue, 500); assert.equal(row.profit, 250);
    const inv = (await c.get('/api/reports/inventory')).body;
    assert.equal(inv.rows.find((x) => x.sku === 'SP-1').qty, 70);
    for (const name of ['movements', 'purchases', 'stagnant', 'valuation', 'supplier_balances']) {
      const r = await c.get('/api/reports/' + name + '?from=2000-01-01');
      assert.equal(r.status, 200, name);
    }
    const x = await c.get('/api/reports/inventory?format=xlsx');
    assert.equal(x.status, 200);
    assert.equal(x.body.slice(0, 2).toString(), 'PK');
    await c.post('/api/products', product({ sku: 'LOW-1', min_stock: 10, initial_qty: 3, initial_warehouse_id: 1 }));
    const a = (await c.get('/api/alerts')).body;
    assert.ok(a.low.some((x) => x.sku === 'LOW-1'));
    assert.ok(a.reorder.some((x) => x.sku === 'LOW-1' && x.suggested_qty > 0));
    const d = (await c.get('/api/dashboard')).body;
    assert.ok(d.totals.total >= 2);
  });
  await t.test('integrity check passes', async () => {
    const r = await c.get('/api/integrity');
    assert.equal(r.body.ok, true);
  });
  await t.test('audit log records every operation', async () => {
    const r = await c.get('/api/audit?limit=200');
    const actions = new Set(r.body.rows.map((x) => x.action));
    for (const a of ['login', 'create', 'receive', 'return', 'stock_return_out']) assert.ok(actions.has(a), a);
    assert.throws(() => env.db.run('DELETE FROM audit_log'), /immutable/);
  });
});

test('backup & restore', async (t) => {
  const env = await setup(); const c = env.client;
  t.after(env.close);
  await c.post('/api/products', product({ sku: 'BK-1', initial_qty: 10, initial_warehouse_id: 1 }));
  const b = await c.post('/api/backups');
  assert.equal(b.status, 200);
  await c.post('/api/products', product({ sku: 'BK-2' }));
  assert.equal((await c.get('/api/products')).body.total, 2);
  const r = await c.post(`/api/backups/${b.body.name}/restore`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c2 = await login(env.base, 'admin', 'Admin12345');
  const list = (await c2.get('/api/products')).body;
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].sku, 'BK-1');
  assert.ok((await c2.get('/api/backups')).body.some((x) => x.name === r.body.safety_backup));
  // download + upload-restore round trip
  assert.equal((await c2.get(`/api/backups/..%2F..%2Fetc%2Fpasswd/download`)).status, 400); // path traversal
  const dl = await c2.get(`/api/backups/${b.body.name}/download`);
  assert.equal(dl.body.slice(0, 15).toString(), 'SQLite format 3');
  const up = await c2.call('POST', '/api/backups/upload-restore', undefined, {});
  assert.equal(up.status, 400);
  const bad = await fetch(env.base + '/api/backups/upload-restore', { method: 'POST', headers: { cookie: c2.cookie, 'x-csrf-token': c2.csrf, 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(500, 1) });
  assert.equal(bad.status, 400);
  const good = await fetch(env.base + '/api/backups/upload-restore', { method: 'POST', headers: { cookie: c2.cookie, 'x-csrf-token': c2.csrf, 'Content-Type': 'application/octet-stream' }, body: dl.body });
  assert.equal(good.status, 200);
});

test('first-run setup: manager chooses username & password', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-setup-'));
  const db = new Database(path.join(dir, 'test.db'));
  db.run("INSERT INTO warehouses(code, name) VALUES ('MAIN','المستودع الرئيسي')");
  const { server } = createApp({ db, logger: silent, loginLimit: 1000, apiLimit: 100000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((r) => server.close(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); })));
  const post = (body) => fetch(base + '/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const good = { company_name: 'شركة الاختبار', currency: 'ر.ي', full_name: 'أحمد', username: 'ahmed', password: 'Strong123', warehouse_name: 'مستودع صنعاء' };

  await t.test('status reports setup needed', async () => {
    assert.equal((await (await fetch(base + '/api/setup/status')).json()).needs_setup, true);
  });
  await t.test('validation: weak password and bad username rejected', async () => {
    assert.equal((await post({ ...good, password: '123' })).status, 400);
    assert.equal((await post({ ...good, username: 'a b' })).status, 400);
    assert.equal(db.get('SELECT COUNT(*) n FROM users').n, 0);
  });
  await t.test('concurrent setup creates exactly one admin', async () => {
    const res = await Promise.all([post(good), post({ ...good, username: 'intruder' }), post({ ...good, username: 'other' })]);
    assert.equal(res.filter((r) => r.status === 200).length, 1);
    assert.equal(res.filter((r) => r.status === 409).length, 2);
    assert.equal(db.get('SELECT COUNT(*) n FROM users').n, 1);
  });
  await t.test('setup applied: admin role, company, currency, warehouse; no forced password change', async () => {
    const u = db.get('SELECT * FROM users');
    assert.equal(u.role, 'admin'); assert.equal(u.must_change_password, 0);
    assert.equal(db.setting('company_name'), 'شركة الاختبار');
    assert.equal(db.setting('currency'), 'ر.ي');
    assert.equal(db.get('SELECT name FROM warehouses WHERE id = 1').name, 'مستودع صنعاء');
  });
  await t.test('chosen credentials log in; setup is closed afterwards', async () => {
    const winner = db.get('SELECT username FROM users').username;
    const c = await login(base, winner, 'Strong123');
    assert.equal(c.status, 200);
    assert.equal((await c.get('/api/products')).status, 200);
    assert.equal((await (await fetch(base + '/api/setup/status')).json()).needs_setup, false);
    assert.equal((await post({ ...good, username: 'late' })).status, 409);
  });
});

test('setup token protects first-run setup when configured', async (t) => {
  process.env.SETUP_TOKEN = 'secret-token-1';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-setup2-'));
  const db = new Database(path.join(dir, 'test.db'));
  const { server } = createApp({ db, logger: silent, loginLimit: 1000, apiLimit: 100000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((r) => { delete process.env.SETUP_TOKEN; server.close(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); }); }));
  const post = (body) => fetch(base + '/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const good = { company_name: 'X', currency: '$', full_name: 'Y', username: 'boss', password: 'Strong123' };
  assert.equal((await (await fetch(base + '/api/setup/status')).json()).token_required, true);
  assert.equal((await post(good)).status, 400);
  assert.equal((await post({ ...good, setup_token: 'wrong' })).status, 400);
  assert.equal((await post({ ...good, setup_token: 'secret-token-1' })).status, 200);
});
