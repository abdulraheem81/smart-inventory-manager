'use strict';
const crypto = require('node:crypto');

class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const bad = (msg, details) => new HttpError(400, msg, details);
const notFound = (msg = 'العنصر غير موجود') => new HttpError(404, msg);
const conflict = (msg) => new HttpError(409, msg);
const forbidden = (msg = 'ليست لديك صلاحية لتنفيذ هذا الإجراء') => new HttpError(403, msg);

/* ---------- Validation ---------- */
/**
 * Small declarative validator.
 * schema: { field: { type: 'string'|'number'|'int'|'bool'|'date'|'id'|'enum', required, min, max, maxLen, values, label, pattern, default } }
 */
function validate(input, schema, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('بيانات الطلب غير صالحة');
  const out = {};
  const errors = {};
  for (const [key, rule] of Object.entries(schema)) {
    const label = rule.label || key;
    let v = input[key];
    if (typeof v === 'string') v = v.trim();
    const empty = v === undefined || v === null || v === '';
    if (empty) {
      if (partial && !(key in input)) continue;
      if (rule.required) { errors[key] = `${label} مطلوب`; continue; }
      out[key] = rule.default !== undefined ? rule.default : null;
      continue;
    }
    switch (rule.type) {
      case 'string': {
        v = String(v);
        if (rule.maxLen && v.length > rule.maxLen) errors[key] = `${label} يجب ألا يتجاوز ${rule.maxLen} حرفاً`;
        else if (rule.minLen && v.length < rule.minLen) errors[key] = `${label} يجب ألا يقل عن ${rule.minLen} أحرف`;
        else if (rule.pattern && !rule.pattern.test(v)) errors[key] = rule.patternMsg || `${label} غير صالح`;
        break;
      }
      case 'number': case 'int': case 'id': {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
        if (!Number.isFinite(n)) { errors[key] = `${label} يجب أن يكون رقماً`; break; }
        if ((rule.type === 'int' || rule.type === 'id') && !Number.isInteger(n)) { errors[key] = `${label} يجب أن يكون عدداً صحيحاً`; break; }
        if (rule.type === 'id' && n <= 0) { errors[key] = `${label} غير صالح`; break; }
        if (rule.min !== undefined && n < rule.min) { errors[key] = `${label} يجب ألا يقل عن ${rule.min}`; break; }
        if (rule.gt !== undefined && !(n > rule.gt)) { errors[key] = `${label} يجب أن يكون أكبر من ${rule.gt}`; break; }
        if (rule.max !== undefined && n > rule.max) { errors[key] = `${label} يجب ألا يزيد عن ${rule.max}`; break; }
        v = Math.round(n * 10000) / 10000; // avoid float noise (4 decimal places)
        break;
      }
      case 'bool': v = v === true || v === 1 || v === '1' || v === 'true'; break;
      case 'date': {
        v = String(v);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) errors[key] = `${label} تاريخ غير صالح`;
        break;
      }
      case 'enum': if (!rule.values.includes(v)) errors[key] = `${label} قيمة غير مسموحة`; break;
      default: break;
    }
    out[key] = v;
  }
  if (Object.keys(errors).length) throw bad(Object.values(errors)[0], errors);
  return out;
}

/* ---------- Passwords (scrypt) ---------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  try {
    const [alg, saltB64, hashB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
function passwordPolicy(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'كلمة المرور يجب ألا تقل عن 8 أحرف';
  if (pw.length > 128) return 'كلمة المرور طويلة جداً';
  if (!/[A-Za-z؀-ۿ]/.test(pw) || !/\d/.test(pw)) return 'كلمة المرور يجب أن تحتوي على حروف وأرقام';
  return null;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const nowIso = () => new Date().toISOString();
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => '\\' + c)}%`;

function paging(q, maxLimit = 200) {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 25, 1), maxLimit);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  return { limit, page, offset: (page - 1) * limit };
}

/** Detect image type from magic bytes (never trust client-provided mime). */
function sniffImage(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length > 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  return null;
}

module.exports = {
  HttpError, bad, notFound, conflict, forbidden, validate,
  hashPassword, verifyPassword, passwordPolicy, sha256, randomToken, nowIso,
  round2, round4, like, paging, sniffImage,
};
