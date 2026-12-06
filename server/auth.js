'use strict';
const { hashPassword, verifyPassword, sha256, randomToken, HttpError, forbidden } = require('./util');

const ROLES = {
  admin: { label: 'مدير النظام', perms: ['*'] },
  manager: {
    label: 'مدير', perms: [
      'products.read', 'products.write', 'products.delete', 'stock.move', 'stock.adjust', 'stock.transfer',
      'sales.read', 'sales.create', 'sales.return', 'purchases.read', 'purchases.write', 'purchases.receive', 'payments.write',
      'suppliers.read', 'suppliers.write', 'warehouses.read', 'warehouses.write', 'reports.read', 'reports.financial', 'audit.read',
    ],
  },
  storekeeper: {
    label: 'أمين مستودع', perms: [
      'products.read', 'products.write', 'stock.move', 'stock.adjust', 'stock.transfer', 'sales.read',
      'purchases.read', 'purchases.receive', 'suppliers.read', 'warehouses.read', 'reports.read',
    ],
  },
  sales: { label: 'موظف مبيعات', perms: ['products.read', 'sales.read', 'sales.create', 'sales.return', 'warehouses.read', 'reports.read'] },
  viewer: { label: 'مشاهد', perms: ['products.read', 'sales.read', 'purchases.read', 'suppliers.read', 'warehouses.read', 'reports.read'] },
};

function can(user, perm) {
  if (!user) return false;
  const r = ROLES[user.role];
  return !!r && (r.perms.includes('*') || r.perms.includes(perm));
}
function require_(user, perm) { if (!can(user, perm)) throw forbidden(); }
function permsOf(role) {
  const r = ROLES[role];
  if (!r) return [];
  if (r.perms.includes('*')) return ['*'];
  return r.perms;
}

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

function login(db, { username, password, ip, userAgent }) {
  const user = db.get('SELECT * FROM users WHERE username = ?', String(username || '').trim());
  const generic = new HttpError(401, 'اسم المستخدم أو كلمة المرور غير صحيحة');
  if (!user) { verifyPassword(String(password || ''), 'scrypt$AAAA$AAAA'); throw generic; } // equalise timing
  if (!user.active) throw new HttpError(403, 'هذا الحساب موقوف، تواصل مع مدير النظام');
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    throw new HttpError(423, 'تم قفل الحساب مؤقتاً بسبب محاولات دخول فاشلة متكررة، حاول لاحقاً');
  }
  if (!verifyPassword(String(password || ''), user.password_hash)) {
    const failed = user.failed_logins + 1;
    const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null;
    db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', lock ? 0 : failed, lock, user.id);
    audit(db, { user, ip }, 'login_failed', 'user', user.id, lock ? { locked: true } : null);
    throw generic;
  }
  const token = randomToken();
  const csrf = randomToken(24);
  const hours = Number(db.setting('session_hours')) || 12;
  const expires = new Date(Date.now() + hours * 3600000).toISOString();
  db.tx(() => {
    db.run("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    db.run('INSERT INTO sessions(token_hash, user_id, csrf_token, ip, user_agent, expires_at) VALUES (?,?,?,?,?,?)',
      sha256(token), user.id, csrf, ip, String(userAgent || '').slice(0, 300), expires);
    db.run("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", user.id);
  });
  audit(db, { user, ip }, 'login', 'user', user.id);
  return { token, csrf, expires, user: publicUser(user) };
}

function resolveSession(db, token) {
  if (!token) return null;
  const row = db.get(`SELECT s.csrf_token, s.expires_at, s.token_hash, u.* FROM sessions s JOIN users u ON u.id = s.user_id
                      WHERE s.token_hash = ?`, sha256(token));
  if (!row) return null;
  if (new Date(row.expires_at) < new Date() || !row.active) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', row.token_hash);
    return null;
  }
  return { user: row, csrf: row.csrf_token, tokenHash: row.token_hash };
}

function logout(db, tokenHash) { db.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash); }

function publicUser(u) {
  return {
    id: u.id, username: u.username, full_name: u.full_name, role: u.role, role_label: ROLES[u.role]?.label,
    active: !!u.active, must_change_password: !!u.must_change_password, last_login_at: u.last_login_at, created_at: u.created_at,
    permissions: permsOf(u.role),
  };
}

function createUser(db, { username, full_name, password, role, must_change_password = 1 }) {
  const r = db.run('INSERT INTO users(username, full_name, password_hash, role, must_change_password) VALUES (?,?,?,?,?)',
    username, full_name, hashPassword(password), role, must_change_password ? 1 : 0);
  return Number(r.lastInsertRowid);
}

function audit(db, ctx, action, entity, entityId, details) {
  try {
    db.run('INSERT INTO audit_log(user_id, username, action, entity, entity_id, details, ip) VALUES (?,?,?,?,?,?,?)',
      ctx?.user?.id ?? null, ctx?.user?.username ?? null, action, entity ?? null, entityId == null ? null : String(entityId),
      details ? JSON.stringify(details) : null, ctx?.ip ?? null);
  } catch (e) { console.error('audit failed', e.message); }
}

module.exports = { ROLES, can, require: require_, permsOf, login, logout, resolveSession, publicUser, createUser, audit };
