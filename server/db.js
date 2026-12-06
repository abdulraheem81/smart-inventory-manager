'use strict';
/**
 * Database layer — SQLite (node:sqlite, built into Node.js ≥ 22).
 * - WAL journal for concurrent readers.
 * - All stock-changing work runs inside BEGIN IMMEDIATE transactions.
 * - Movements (stock ledger) are append-only: UPDATE/DELETE blocked by triggers.
 * - stock.qty has CHECK (qty >= 0) as a last line of defence against negative balances.
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','storekeeper','sales','viewer')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  ip TEXT, user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact_person TEXT, phone TEXT, email TEXT, address TEXT, tax_no TEXT, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  location TEXT, address TEXT, manager TEXT, phone TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE COLLATE NOCASE,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  category_id INTEGER REFERENCES categories(id),
  supplier_id INTEGER REFERENCES suppliers(id),
  unit TEXT NOT NULL DEFAULT 'قطعة',
  purchase_price REAL NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  avg_cost REAL NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  sale_price REAL NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
  min_stock REAL NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  reorder_qty REAL NOT NULL DEFAULT 0 CHECK (reorder_qty >= 0),
  storage_location TEXT,
  has_image INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_products_name ON products(name);
CREATE INDEX IF NOT EXISTS ix_products_cat ON products(category_id);

CREATE TABLE IF NOT EXISTS product_images (
  product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Current balance per product per warehouse. Only the inventory engine writes here.
CREATE TABLE IF NOT EXISTS stock (
  product_id INTEGER NOT NULL REFERENCES products(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  qty REAL NOT NULL DEFAULT 0 CHECK (qty >= 0),
  bin_location TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (product_id, warehouse_id)
);
CREATE INDEX IF NOT EXISTS ix_stock_wh ON stock(warehouse_id);

-- Stock ledger (immutable)
CREATE TABLE IF NOT EXISTS movements (
  id INTEGER PRIMARY KEY,
  ref_no TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('OPENING','IN','OUT','SALE','PURCHASE','RETURN_IN','RETURN_OUT','ADJUST','TRANSFER_OUT','TRANSFER_IN')),
  product_id INTEGER NOT NULL REFERENCES products(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  qty_change REAL NOT NULL CHECK (qty_change <> 0),
  qty_before REAL NOT NULL,
  qty_after REAL NOT NULL CHECK (qty_after >= 0),
  unit_cost REAL,
  unit_price REAL,
  reason TEXT NOT NULL,
  doc_type TEXT, doc_id INTEGER,
  counterpart_warehouse_id INTEGER REFERENCES warehouses(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_mov_product ON movements(product_id, created_at);
CREATE INDEX IF NOT EXISTS ix_mov_wh ON movements(warehouse_id, created_at);
CREATE INDEX IF NOT EXISTS ix_mov_created ON movements(created_at);
CREATE INDEX IF NOT EXISTS ix_mov_ref ON movements(ref_no);

CREATE TRIGGER IF NOT EXISTS trg_movements_no_update BEFORE UPDATE ON movements
BEGIN SELECT RAISE(ABORT, 'movements are immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_movements_no_delete BEFORE DELETE ON movements
BEGIN SELECT RAISE(ABORT, 'movements are immutable'); END;

-- Guards against double-submission (same request processed twice)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY,
  sale_no TEXT NOT NULL UNIQUE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  customer_name TEXT,
  notes TEXT,
  subtotal REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  cost_total REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','returned','partially_returned')),
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty REAL NOT NULL CHECK (qty > 0),
  returned_qty REAL NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  unit_price REAL NOT NULL CHECK (unit_price >= 0),
  unit_cost REAL NOT NULL DEFAULT 0,
  CHECK (returned_qty <= qty)
);
CREATE INDEX IF NOT EXISTS ix_sale_items_sale ON sale_items(sale_id);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY,
  po_no TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','partial','received','cancelled')),
  order_date TEXT NOT NULL,
  expected_date TEXT,
  notes TEXT,
  total REAL NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS po_items (
  id INTEGER PRIMARY KEY,
  po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty_ordered REAL NOT NULL CHECK (qty_ordered > 0),
  qty_received REAL NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_cost REAL NOT NULL CHECK (unit_cost >= 0)
);
CREATE INDEX IF NOT EXISTS ix_po_items_po ON po_items(po_id);

CREATE TABLE IF NOT EXISTS supplier_invoices (
  id INTEGER PRIMARY KEY,
  invoice_no TEXT NOT NULL,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  po_id INTEGER REFERENCES purchase_orders(id),
  invoice_date TEXT NOT NULL,
  due_date TEXT,
  total REAL NOT NULL CHECK (total >= 0),
  paid REAL NOT NULL DEFAULT 0 CHECK (paid >= 0),
  notes TEXT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (supplier_id, invoice_no),
  CHECK (paid <= total + 0.000001)
);
CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  invoice_id INTEGER REFERENCES supplier_invoices(id),
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL DEFAULT 'cash',
  reference TEXT,
  paid_at TEXT NOT NULL,
  notes TEXT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  username TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_audit_created ON audit_log(created_at);
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit log is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit log is immutable'); END;
`;

const DEFAULT_SETTINGS = {
  company_name: 'شركتي',
  currency: 'ر.س',
  stagnant_days: '90',
  allow_negative_stock: '0',
  session_hours: '12',
  backup_keep: '14',
};

class Database {
  constructor(file) {
    this.file = file;
    this.open();
  }

  open() {
    if (this.file !== ':memory:') fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    const insert = this.db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insert.run(k, v);
    this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
    this._stmts = new Map();
    this._txDepth = 0;
  }

  close() {
    try { this.db.close(); } catch { /* ignore */ }
  }

  prepare(sql) {
    let s = this._stmts.get(sql);
    if (!s) { s = this.db.prepare(sql); this._stmts.set(sql, s); }
    return s;
  }
  get(sql, ...p) { return this.prepare(sql).get(...p); }
  all(sql, ...p) { return this.prepare(sql).all(...p); }
  run(sql, ...p) { return this.prepare(sql).run(...p); }
  exec(sql) { return this.db.exec(sql); }

  /**
   * Run fn inside a write transaction (BEGIN IMMEDIATE takes the write lock up-front,
   * so two processes can never interleave read-check-write on stock). Nested calls use savepoints.
   */
  tx(fn) {
    if (this._txDepth > 0) {
      const sp = `sp_${this._txDepth}`;
      this.db.exec(`SAVEPOINT ${sp}`);
      this._txDepth++;
      try { const r = fn(); this.db.exec(`RELEASE ${sp}`); return r; }
      catch (e) { this.db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`); throw e; }
      finally { this._txDepth--; }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this._txDepth++;
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
    finally { this._txDepth--; }
  }

  setting(key) { const r = this.get('SELECT value FROM settings WHERE key = ?', key); return r ? r.value : DEFAULT_SETTINGS[key]; }
  settings() { const o = {}; for (const r of this.all('SELECT key, value FROM settings')) o[r.key] = r.value; return o; }

  /** Sequential document numbers, e.g. SO-2026-000123 (inside the caller's transaction). */
  nextNumber(prefix) {
    const year = new Date().getFullYear();
    const name = `${prefix}-${year}`;
    this.run('INSERT INTO counters(name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', name);
    const { value } = this.get('SELECT value FROM counters WHERE name = ?', name);
    return `${name}-${String(value).padStart(6, '0')}`;
  }
}

const REQUIRED_TABLES = ['users', 'products', 'warehouses', 'stock', 'movements', 'settings'];

module.exports = { Database, REQUIRED_TABLES, SCHEMA_VERSION };
