#!/usr/bin/env node
'use strict';
/**
 * Smart Inventory Manager — entry point.
 *   node server/index.js
 * Environment variables (all optional):
 *   PORT=3000  HOST=0.0.0.0  DB_PATH=./data/inventory.db
 *   ADMIN_USERNAME=admin  ADMIN_PASSWORD=...   (used only when the database has no users yet)
 *   SECURE_COOKIES=1  (set when served over HTTPS)   TRUST_PROXY=1 (behind a reverse proxy)
 */
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`Smart Inventory Manager يتطلب Node.js 22.5 أو أحدث (الإصدار الحالي ${process.versions.node}).`);
  process.exit(1);
}
// node:sqlite needs --experimental-sqlite on Node 22.5–22.12; re-launch with the flag if required.
try { require('node:sqlite'); } catch {
  if (!process.execArgv.includes('--experimental-sqlite')) {
    const { spawnSync } = require('node:child_process');
    const r = spawnSync(process.execPath, ['--experimental-sqlite', '--no-warnings', ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  throw new Error('node:sqlite غير متاح');
}
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w); });

const path = require('node:path');
const fs = require('node:fs');
const { Database } = require('./db');
const { createApp } = require('./app');
const auth = require('./auth');
const { randomToken } = require('./util');
const { createBackup, pruneBackups } = require('./routes/admin');

loadEnvFile(path.join(__dirname, '..', '.env'));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'inventory.db'));

const db = new Database(DB_PATH);
bootstrap(db);

const { server } = createApp({ db, secureCookies: process.env.SECURE_COOKIES === '1', trustProxy: process.env.TRUST_PROXY === '1' });
server.listen(PORT, HOST, () => {
  console.log(`\n  Smart Inventory Manager يعمل الآن`);
  console.log(`  ➜  http://localhost:${PORT}`);
  console.log(`  قاعدة البيانات: ${DB_PATH}\n`);
});

// Automatic daily backup (first one 1 minute after start), keeps the last N.
function autoBackup() {
  try {
    const b = createBackup(db, 'auto');
    pruneBackups(db, Number(db.setting('backup_keep')) || 14);
    console.log(`[backup] ${b.name}`);
  } catch (e) { console.error('[backup] failed:', e.message); }
}
setTimeout(autoBackup, 60_000).unref();
setInterval(autoBackup, 24 * 3600_000).unref();
// housekeeping
setInterval(() => {
  try {
    db.run("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    db.run("DELETE FROM idempotency_keys WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 days')");
  } catch { /* */ }
}, 3600_000).unref();

function shutdown() {
  console.log('\nإيقاف الخادم...');
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function bootstrap(database) {
  const users = database.get('SELECT COUNT(*) n FROM users').n;
  if (!users) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    const generated = !process.env.ADMIN_PASSWORD;
    const password = process.env.ADMIN_PASSWORD || ('Sim-' + randomToken(9));
    auth.createUser(database, { username, full_name: 'مدير النظام', password, role: 'admin', must_change_password: 1 });
    console.log('══════════════════════════════════════════════');
    console.log(' تم إنشاء حساب مدير النظام الأول');
    console.log(`   اسم المستخدم: ${username}`);
    console.log(`   كلمة المرور : ${generated ? password : '(من متغير ADMIN_PASSWORD)'}`);
    console.log(' سيُطلب منك تغيير كلمة المرور عند أول دخول.');
    console.log('══════════════════════════════════════════════');
    if (generated) {
      const f = path.join(path.dirname(DB_PATH), 'INITIAL_ADMIN_PASSWORD.txt');
      fs.writeFileSync(f, `username: ${username}\npassword: ${password}\n(احذف هذا الملف بعد تغيير كلمة المرور)\n`, { mode: 0o600 });
    }
  }
  if (!database.get('SELECT COUNT(*) n FROM warehouses').n) {
    database.run("INSERT INTO warehouses(code, name, location) VALUES ('MAIN', 'المستودع الرئيسي', '')");
  }
}

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
