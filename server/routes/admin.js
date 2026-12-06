'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { validate, bad, notFound, conflict, hashPassword, verifyPassword, passwordPolicy, paging, like } = require('../util');
const auth = require('../auth');
const { REQUIRED_TABLES } = require('../db');
const { verifyLedger } = require('../inventory');

const USERNAME = /^[A-Za-z0-9._-]{3,40}$/;
const crypto = require('node:crypto');
const tokenMatches = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ---------- Backups ---------- */
function backupDir(db) { return path.join(path.dirname(db.file), 'backups'); }
function stamp() { return new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15); }

function createBackup(db, label = 'manual') {
  if (db.file === ':memory:') throw bad('النسخ الاحتياطي غير متاح لقاعدة بيانات في الذاكرة');
  const dir = backupDir(db);
  fs.mkdirSync(dir, { recursive: true });
  const name = `sim-${stamp()}-${label}-${Math.random().toString(36).slice(2, 6)}.db`;
  const target = path.join(dir, name);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  return { name, size: fs.statSync(target).size };
}
function listBackups(db) {
  const dir = backupDir(db);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^sim-[\w-]+\.db$/.test(f)).map((f) => {
    const st = fs.statSync(path.join(dir, f));
    return { name: f, size: st.size, created_at: st.mtime.toISOString() };
  }).sort((a, b) => b.created_at.localeCompare(a.created_at));
}
function pruneBackups(db, keep) {
  const auto = listBackups(db).filter((b) => b.name.includes('-auto-'));
  for (const b of auto.slice(keep)) fs.unlinkSync(path.join(backupDir(db), b.name));
}
function safeBackupPath(db, name) {
  if (!/^sim-[\w-]+\.db$/.test(String(name))) throw bad('اسم ملف غير صالح');
  const p = path.join(backupDir(db), name);
  if (!fs.existsSync(p)) throw notFound('النسخة الاحتياطية غير موجودة');
  return p;
}
function validateDbFile(file) {
  let check;
  try {
    check = new DatabaseSync(file, { readOnly: true });
    const ok = check.prepare('PRAGMA integrity_check').get();
    if (Object.values(ok)[0] !== 'ok') throw new Error('integrity');
    const tables = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name));
    for (const t of REQUIRED_TABLES) if (!tables.has(t)) throw new Error('missing ' + t);
    const admins = check.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").get().n;
    if (!admins) throw new Error('no admin');
  } catch (e) {
    throw bad('الملف ليس نسخة احتياطية صالحة من Smart Inventory Manager');
  } finally { try { check && check.close(); } catch { /* */ } }
}
function restoreFrom(db, sourceFile) {
  validateDbFile(sourceFile);
  const safety = createBackup(db, 'pre-restore');
  const tmp = db.file + '.restore-tmp';
  fs.copyFileSync(sourceFile, tmp);
  db.close();
  try {
    for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(db.file + ext); } catch { /* */ } }
    fs.renameSync(tmp, db.file);
  } finally {
    db.open();
  }
  return { safety_backup: safety.name };
}

function register(r) {
  /* ---------- First-run setup (only while no user exists) ---------- */
  r.get('/api/setup/status', { public: true }, ({ db }) => ({
    needs_setup: db.get('SELECT COUNT(*) n FROM users').n === 0,
    token_required: !!process.env.SETUP_TOKEN,
  }));
  r.post('/api/setup', { public: true, rateLimit: 'login' }, (ctx) => {
    const { db } = ctx;
    const v = validate(ctx.body, {
      company_name: { type: 'string', required: true, maxLen: 150, label: 'اسم المنشأة' },
      currency: { type: 'string', required: true, maxLen: 10, label: 'العملة' },
      full_name: { type: 'string', required: true, maxLen: 100, label: 'الاسم الكامل' },
      username: { type: 'string', required: true, pattern: USERNAME, patternMsg: 'اسم المستخدم: 3-40 حرفاً لاتينياً أو أرقام أو . _ -', label: 'اسم المستخدم' },
      password: { type: 'string', required: true, label: 'كلمة المرور' },
      warehouse_name: { type: 'string', maxLen: 100, label: 'اسم المستودع الرئيسي' },
      setup_token: { type: 'string', maxLen: 200 },
    });
    if (process.env.SETUP_TOKEN && !tokenMatches(v.setup_token || '', process.env.SETUP_TOKEN)) throw bad('رمز الإعداد غير صحيح', { setup_token: 'رمز الإعداد غير صحيح' });
    const err = passwordPolicy(v.password); if (err) throw bad(err, { password: err });
    db.tx(() => {
      if (db.get('SELECT COUNT(*) n FROM users').n > 0) throw conflict('تم إعداد النظام مسبقاً. سجّل الدخول بحساب المدير');
      auth.createUser(db, { username: v.username, full_name: v.full_name, password: v.password, role: 'admin', must_change_password: 0 });
      for (const [k, val] of [['company_name', v.company_name], ['currency', v.currency]]) db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)', k, val);
      if (v.warehouse_name) {
        const w = db.get('SELECT id FROM warehouses ORDER BY id LIMIT 1');
        if (w && !db.get('SELECT 1 FROM warehouses WHERE name = ? AND id <> ?', v.warehouse_name, w.id)) db.run('UPDATE warehouses SET name = ? WHERE id = ?', v.warehouse_name, w.id);
      }
    });
    const user = db.get('SELECT * FROM users WHERE username = ?', v.username);
    auth.audit(db, { user, ip: ctx.ip }, 'setup', 'user', user.id, { company_name: v.company_name });
    const s = auth.login(db, { username: v.username, password: v.password, ip: ctx.ip, userAgent: ctx.req.headers['user-agent'] });
    ctx.setCookie('sim_session', s.token, { expires: s.expires });
    return { user: s.user, csrf: s.csrf };
  });

  /* ---------- Auth ---------- */
  r.post('/api/auth/login', { public: true, rateLimit: 'login' }, (ctx) => {
    const v = validate(ctx.body, {
      username: { type: 'string', required: true, maxLen: 60, label: 'اسم المستخدم' },
      password: { type: 'string', required: true, maxLen: 200, label: 'كلمة المرور' },
    });
    const s = auth.login(ctx.db, { ...v, ip: ctx.ip, userAgent: ctx.req.headers['user-agent'] });
    ctx.setCookie('sim_session', s.token, { expires: s.expires });
    return { user: s.user, csrf: s.csrf };
  });
  r.post('/api/auth/logout', {}, (ctx) => {
    auth.logout(ctx.db, ctx.session.tokenHash);
    auth.audit(ctx.db, ctx, 'logout', 'user', ctx.user.id);
    ctx.setCookie('sim_session', '', { expires: new Date(0).toISOString() });
    return { ok: true };
  });
  r.get('/api/auth/me', { allowPasswordChange: true }, (ctx) => ({
    user: auth.publicUser(ctx.user), csrf: ctx.session.csrf,
    settings: { company_name: ctx.db.setting('company_name'), currency: ctx.db.setting('currency'), stagnant_days: ctx.db.setting('stagnant_days') },
  }));
  r.post('/api/auth/change-password', { allowPasswordChange: true, rateLimit: 'login' }, (ctx) => {
    const v = validate(ctx.body, {
      current_password: { type: 'string', required: true, label: 'كلمة المرور الحالية' },
      new_password: { type: 'string', required: true, label: 'كلمة المرور الجديدة' },
    });
    if (!verifyPassword(v.current_password, ctx.user.password_hash)) throw bad('كلمة المرور الحالية غير صحيحة');
    const err = passwordPolicy(v.new_password); if (err) throw bad(err);
    if (v.new_password === v.current_password) throw bad('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
    ctx.db.tx(() => {
      ctx.db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(v.new_password), ctx.user.id);
      ctx.db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', ctx.user.id, ctx.session.tokenHash);
    });
    auth.audit(ctx.db, ctx, 'change_password', 'user', ctx.user.id);
    return { ok: true };
  });

  /* ---------- Users ---------- */
  r.get('/api/users', { perm: 'users.manage' }, ({ db }) => db.all('SELECT * FROM users ORDER BY id').map(auth.publicUser));
  r.get('/api/users/options', { perm: 'reports.read' }, ({ db }) => db.all('SELECT id, full_name FROM users ORDER BY full_name'));
  r.get('/api/roles', {}, () => Object.entries(auth.ROLES).map(([k, v]) => ({ key: k, label: v.label, perms: v.perms })));
  r.post('/api/users', { perm: 'users.manage' }, (ctx) => {
    const v = validate(ctx.body, {
      username: { type: 'string', required: true, pattern: USERNAME, patternMsg: 'اسم المستخدم: 3-40 حرفاً لاتينياً أو أرقام أو . _ -', label: 'اسم المستخدم' },
      full_name: { type: 'string', required: true, maxLen: 100, label: 'الاسم الكامل' },
      password: { type: 'string', required: true, label: 'كلمة المرور' },
      role: { type: 'enum', values: Object.keys(auth.ROLES), required: true, label: 'الدور' },
    });
    const err = passwordPolicy(v.password); if (err) throw bad(err);
    if (ctx.db.get('SELECT 1 FROM users WHERE username = ?', v.username)) throw conflict('اسم المستخدم مستخدم مسبقاً');
    const id = auth.createUser(ctx.db, { ...v, must_change_password: 1 });
    auth.audit(ctx.db, ctx, 'create', 'user', id, { username: v.username, role: v.role });
    return auth.publicUser(ctx.db.get('SELECT * FROM users WHERE id = ?', id));
  });
  r.put('/api/users/:id', { perm: 'users.manage' }, (ctx) => {
    const id = Number(ctx.params.id); const { db } = ctx;
    const v = validate(ctx.body, {
      full_name: { type: 'string', required: true, maxLen: 100, label: 'الاسم الكامل' },
      role: { type: 'enum', values: Object.keys(auth.ROLES), required: true, label: 'الدور' },
      active: { type: 'bool', default: true },
      password: { type: 'string', label: 'كلمة المرور' },
    });
    const u = db.get('SELECT * FROM users WHERE id = ?', id);
    if (!u) throw notFound('المستخدم غير موجود');
    if (u.role === 'admin' && (v.role !== 'admin' || !v.active)) {
      const admins = db.get("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?", id).n;
      if (!admins) throw conflict('يجب أن يبقى مدير نظام نشط واحد على الأقل');
    }
    if (v.password) { const err = passwordPolicy(v.password); if (err) throw bad(err); }
    db.tx(() => {
      db.run('UPDATE users SET full_name = ?, role = ?, active = ?, locked_until = NULL, failed_logins = 0 WHERE id = ?', v.full_name, v.role, v.active ? 1 : 0, id);
      if (v.password) db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', hashPassword(v.password), id);
      if (!v.active || v.password || v.role !== u.role) db.run('DELETE FROM sessions WHERE user_id = ?', id);
    });
    auth.audit(db, ctx, 'update', 'user', id, { role: v.role, active: v.active, password_reset: !!v.password });
    return auth.publicUser(db.get('SELECT * FROM users WHERE id = ?', id));
  });

  /* ---------- Settings ---------- */
  r.get('/api/settings', { perm: 'settings.manage' }, ({ db }) => db.settings());
  r.put('/api/settings', { perm: 'settings.manage' }, (ctx) => {
    const v = validate(ctx.body, {
      company_name: { type: 'string', required: true, maxLen: 150, label: 'اسم المنشأة' },
      currency: { type: 'string', required: true, maxLen: 10, label: 'العملة' },
      stagnant_days: { type: 'int', required: true, min: 7, max: 3650, label: 'مدة الركود (أيام)' },
      session_hours: { type: 'int', required: true, min: 1, max: 720, label: 'مدة الجلسة (ساعات)' },
      backup_keep: { type: 'int', required: true, min: 1, max: 365, label: 'عدد النسخ التلقائية المحفوظة' },
    });
    ctx.db.tx(() => { for (const [k, val] of Object.entries(v)) ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)', k, String(val)); });
    auth.audit(ctx.db, ctx, 'update', 'settings', null, v);
    return ctx.db.settings();
  });

  /* ---------- Audit ---------- */
  r.get('/api/audit', { perm: 'audit.read' }, ({ db, query }) => {
    const w = ['1=1']; const ps = [];
    if (query.entity) { w.push('entity = ?'); ps.push(String(query.entity)); }
    if (query.user_id) { w.push('user_id = ?'); ps.push(Number(query.user_id)); }
    if (query.q) { w.push("(action LIKE ? ESCAPE '\\' OR details LIKE ? ESCAPE '\\' OR entity_id LIKE ? ESCAPE '\\')"); ps.push(like(query.q), like(query.q), like(query.q)); }
    if (query.from) { w.push('created_at >= ?'); ps.push(String(query.from)); }
    if (query.to) { w.push("created_at < date(?, '+1 day')"); ps.push(String(query.to)); }
    const { limit, offset, page } = paging(query);
    const total = db.get(`SELECT COUNT(*) n FROM audit_log WHERE ${w.join(' AND ')}`, ...ps).n;
    const rows = db.all(`SELECT * FROM audit_log WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`, ...ps, limit, offset);
    return { rows, total, page, limit };
  });
  r.get('/api/integrity', { perm: 'audit.read' }, ({ db }) => {
    const mismatches = verifyLedger(db);
    const negative = db.get('SELECT COUNT(*) n FROM stock WHERE qty < 0').n;
    const integrity = Object.values(db.get('PRAGMA quick_check'))[0];
    return { ok: !mismatches.length && !negative && integrity === 'ok', mismatches, negative, integrity, checked_at: new Date().toISOString() };
  });

  /* ---------- Backup & restore ---------- */
  r.get('/api/backups', { perm: 'backup.manage' }, ({ db }) => listBackups(db));
  r.post('/api/backups', { perm: 'backup.manage' }, (ctx) => {
    const b = createBackup(ctx.db, 'manual');
    auth.audit(ctx.db, ctx, 'backup_create', 'backup', b.name);
    return b;
  });
  r.get('/api/backups/:name/download', { perm: 'backup.manage' }, (ctx) => {
    const p = safeBackupPath(ctx.db, ctx.params.name);
    const st = fs.statSync(p);
    ctx.res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${ctx.params.name}"`, 'Content-Length': st.size });
    fs.createReadStream(p).pipe(ctx.res);
    auth.audit(ctx.db, ctx, 'backup_download', 'backup', ctx.params.name);
    return undefined;
  });
  r.delete('/api/backups/:name', { perm: 'backup.manage' }, (ctx) => {
    fs.unlinkSync(safeBackupPath(ctx.db, ctx.params.name));
    auth.audit(ctx.db, ctx, 'backup_delete', 'backup', ctx.params.name);
    return { ok: true };
  });
  r.post('/api/backups/:name/restore', { perm: 'backup.manage' }, (ctx) => {
    const p = safeBackupPath(ctx.db, ctx.params.name);
    const actor = { user: { id: ctx.user.id, username: ctx.user.username }, ip: ctx.ip };
    const res = restoreFrom(ctx.db, p);
    auth.audit(ctx.db, actor, 'backup_restore', 'backup', ctx.params.name, res);
    return { ok: true, ...res };
  });
  r.post('/api/backups/upload-restore', { perm: 'backup.manage', raw: true, bodyLimit: 512 * 1024 * 1024 }, (ctx) => {
    if (!ctx.rawBody || ctx.rawBody.length < 100) throw bad('الملف فارغ');
    if (ctx.rawBody.toString('ascii', 0, 15) !== 'SQLite format 3') throw bad('الملف ليس نسخة احتياطية صالحة');
    const dir = backupDir(ctx.db); fs.mkdirSync(dir, { recursive: true });
    const name = `sim-${stamp()}-uploaded.db`;
    const p = path.join(dir, name);
    fs.writeFileSync(p, ctx.rawBody);
    try { validateDbFile(p); } catch (e) { fs.unlinkSync(p); throw e; }
    const actor = { user: { id: ctx.user.id, username: ctx.user.username }, ip: ctx.ip };
    const res = restoreFrom(ctx.db, p);
    auth.audit(ctx.db, actor, 'backup_restore_upload', 'backup', name, res);
    return { ok: true, ...res };
  });
}

module.exports = { register, createBackup, listBackups, pruneBackups, restoreFrom };
