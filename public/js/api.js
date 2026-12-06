// API client: session cookie + CSRF header + idempotency keys for stock operations.
let csrf = null;
const listeners = { unauthorized: [], mustChangePassword: [] };

export function setCsrf(t) { csrf = t; }
export function on(evt, fn) { listeners[evt].push(fn); }

export class ApiError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

function newKey() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));
}

async function request(method, url, data, { idempotent = false, raw = false } = {}) {
  const headers = {};
  if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
  if (idempotent) headers['Idempotency-Key'] = newKey();
  let body;
  if (raw) { body = data; headers['Content-Type'] = 'application/octet-stream'; }
  else if (data !== undefined) { body = JSON.stringify(data); headers['Content-Type'] = 'application/json'; }
  let res;
  try {
    res = await fetch(url, { method, headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'تعذر الاتصال بالخادم. تحقق من الشبكة ثم أعد المحاولة');
  }
  const ct = res.headers.get('content-type') || '';
  const payload = ct.includes('application/json') ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && !url.endsWith('/login')) listeners.unauthorized.forEach((f) => f());
    if (res.status === 428) listeners.mustChangePassword.forEach((f) => f());
    throw new ApiError(res.status, payload?.error || `خطأ (${res.status})`, payload?.details);
  }
  return payload;
}

export const api = {
  get: (url, params) => {
    if (params) {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
      const s = q.toString(); if (s) url += (url.includes('?') ? '&' : '?') + s;
    }
    return request('GET', url);
  },
  post: (url, data, opts) => request('POST', url, data ?? {}, opts),
  put: (url, data) => request('PUT', url, data),
  del: (url) => request('DELETE', url),
  upload: (url, blob) => request('POST', url, blob, { raw: true }),
};

/** Trigger a file download (xlsx / backup) through a hidden link so the browser handles it. */
export function download(url) {
  const a = document.createElement('a');
  a.href = url; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}
