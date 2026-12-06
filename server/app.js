'use strict';
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');
const { Router, readBody, parseJson, parseCookies, securityHeaders, sendJson, serveStatic, RateLimiter } = require('./http');
const { HttpError, sha256 } = require('./util');
const auth = require('./auth');

function createApp({ db, publicDir = path.join(__dirname, '..', 'public'), secureCookies = false, trustProxy = false, logger = console, loginLimit = 10, apiLimit = 600 } = {}) {
  const router = new Router();
  require('./routes/admin').register(router);
  require('./routes/catalog').register(router);
  require('./routes/stock').register(router);
  require('./routes/purchasing').register(router);
  require('./routes/reports').register(router);
  router.get('/api/health', { public: true }, () => ({ ok: true, time: new Date().toISOString() }));

  const limiters = { login: new RateLimiter(loginLimit, 60_000), api: new RateLimiter(apiLimit, 60_000) };

  async function handle(req, res) {
    securityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
      serveStatic(publicDir, req, res, pathname);
      return;
    }
    const ip = (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;
    const ctx = { req, res, db, ip, query: Object.fromEntries(url.searchParams), params: {}, body: {} };
    try {
      if (!limiters.api.hit(ip)) throw new HttpError(429, 'عدد الطلبات كبير جداً، انتظر قليلاً');
      const m = router.match(req.method, pathname);
      if (!m) throw new HttpError(404, 'المسار غير موجود');
      if (m.methodNotAllowed) throw new HttpError(405, 'الطريقة غير مسموحة');
      const { route, params } = m;
      ctx.params = params;
      const opts = route.opts;
      if (opts.rateLimit && !limiters[opts.rateLimit].hit(ip)) throw new HttpError(429, 'محاولات كثيرة، انتظر دقيقة ثم حاول مجدداً');

      ctx.setCookie = (name, value, { expires }) => {
        res.setHeader('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Expires=${new Date(expires).toUTCString()}${secureCookies ? '; Secure' : ''}`);
      };

      if (!opts.public) {
        const cookies = parseCookies(req.headers.cookie);
        const session = auth.resolveSession(db, cookies.sim_session);
        if (!session) throw new HttpError(401, 'انتهت الجلسة، يرجى تسجيل الدخول');
        ctx.session = session; ctx.user = session.user;
        // CSRF: state-changing requests must echo the per-session token in a header
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const sent = String(req.headers['x-csrf-token'] || '');
          if (!sent || sha256(sent) !== sha256(session.csrf)) throw new HttpError(403, 'رمز الحماية غير صالح، أعد تحميل الصفحة');
        }
        if (ctx.user.must_change_password && !opts.allowPasswordChange) throw new HttpError(428, 'يجب تغيير كلمة المرور أولاً');
        if (opts.perm) auth.require(ctx.user, opts.perm);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
        if (opts.raw) ctx.rawBody = await readBody(req, opts.bodyLimit || 1024 * 1024);
        else ctx.body = await parseJson(req, opts.bodyLimit || 1024 * 1024);
      }

      // Idempotency: a retried/double-clicked request with the same key returns the original result.
      let idemKey = null;
      if (opts.idempotent && req.headers['idempotency-key']) {
        idemKey = `${ctx.user.id}:${String(req.headers['idempotency-key']).slice(0, 100)}`;
        const prev = db.get('SELECT response FROM idempotency_keys WHERE key = ?', idemKey);
        if (prev) { sendJson(res, 200, JSON.parse(prev.response)); return; }
      }

      const result = await route.handler(ctx);
      if (result === undefined) return; // handler streamed its own response
      if (idemKey) {
        try { db.run('INSERT OR IGNORE INTO idempotency_keys(key, user_id, response) VALUES (?,?,?)', idemKey, ctx.user.id, JSON.stringify(result)); } catch { /* */ }
      }
      sendJson(res, 200, result);
    } catch (err) {
      let status = err.status || 500; let message = err.message; const details = err.details;
      if (!err.status) {
        const msg = String(err.message || '');
        if (msg.includes('UNIQUE constraint failed')) { status = 409; message = 'القيمة مستخدمة مسبقاً (تكرار غير مسموح)'; }
        else if (msg.includes('CHECK constraint failed') && msg.includes('qty')) { status = 409; message = 'العملية مرفوضة: ستؤدي إلى رصيد سالب'; }
        else if (msg.includes('CHECK constraint failed')) { status = 400; message = 'قيمة غير صالحة في البيانات'; }
        else if (msg.includes('FOREIGN KEY constraint failed')) { status = 409; message = 'لا يمكن تنفيذ العملية لارتباطها ببيانات أخرى'; }
        else if (msg.includes('database is locked') || msg.includes('SQLITE_BUSY')) { status = 503; message = 'النظام مشغول حالياً، أعد المحاولة'; }
        else { logger.error('[error]', req.method, pathname, err); message = 'حدث خطأ داخلي في الخادم'; }
      }
      if (!res.headersSent) sendJson(res, status, { error: message, details });
      else res.end();
    }
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { logger.error(e); try { res.end(); } catch { /* */ } }); });
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;
  return { server, router };
}

module.exports = { createApp };
