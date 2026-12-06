// UI toolkit: safe HTML templating, formatting, toasts, modals, tables, pager, charts, product picker.
import { api } from './api.js';

/* ---------------- HTML ---------------- */
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function renderVal(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderVal).join('');
  if (v === false || v === null || v === undefined) return '';
  return esc(v);
}
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s; if (i < vals.length) out += renderVal(vals[i]); });
  return new Raw(out);
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ---------------- Formatting ---------------- */
const nf = new Intl.NumberFormat('ar-u-nu-latn', { maximumFractionDigits: 2 });
const mf = new Intl.NumberFormat('ar-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const df = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { year: 'numeric', month: '2-digit', day: '2-digit' });
const dtf = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export const state = { currency: 'ر.س', user: null, settings: {} };
export const fmtNum = (n) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? '—' : nf.format(Number(n)));
export const fmtMoney = (n) => (n === null || n === undefined ? '—' : `${mf.format(Number(n))} ${state.currency}`);
export const fmtDate = (s) => (s ? df.format(new Date(s.length === 10 ? s + 'T00:00:00' : s)) : '—');
export const fmtDateTime = (s) => (s ? dtf.format(new Date(s)) : '—');
export const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
export const daysAgo = (n) => { const d = new Date(Date.now() - n * 86400000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
export const can = (perm) => { const p = state.user?.permissions || []; return p.includes('*') || p.includes(perm); };

export const STATUS = {
  ok: ['متوفر', 'green'], low: ['منخفض', 'amber'], out: ['نافد', 'red'], inactive: ['موقوف', 'gray'],
};
export const badge = (text, color = 'gray') => html`<span class="badge badge-${color}">${text}</span>`;
export const statusBadge = (s) => badge(...(STATUS[s] || [s, 'gray']));
export const MOVE_COLORS = {
  OPENING: 'blue', IN: 'green', PURCHASE: 'green', RETURN_IN: 'teal', TRANSFER_IN: 'indigo',
  OUT: 'red', SALE: 'orange', RETURN_OUT: 'pink', TRANSFER_OUT: 'indigo', ADJUST: 'amber',
};
export const MOVE_LABELS = {
  OPENING: 'رصيد افتتاحي', IN: 'إدخال', OUT: 'إخراج', SALE: 'بيع', PURCHASE: 'استلام مشتريات',
  RETURN_IN: 'مرتجع من عميل', RETURN_OUT: 'مرتجع إلى مورد', ADJUST: 'تسوية جرد', TRANSFER_OUT: 'تحويل صادر', TRANSFER_IN: 'تحويل وارد',
};
export const moveBadge = (t) => badge(MOVE_LABELS[t] || t, MOVE_COLORS[t]);
export const qtyCell = (n) => html`<span class="qty ${n > 0 ? 'pos' : n < 0 ? 'neg' : ''}" dir="ltr">${n > 0 ? '+' : ''}${fmtNum(n)}</span>`;

/* ---------------- Icons (inline SVG, stroke based) ---------------- */
const ICONS = {
  dashboard: 'M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z',
  box: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7 12 12l8.7-5M12 22V12',
  swap: 'M7 16V4M7 4 3 8M7 4l4 4M17 8v12M17 20l4-4M17 20l-4-4',
  cart: 'M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM20 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6',
  truck: 'M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  building: 'M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6M9 10h.01M15 10h.01',
  bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0',
  chart: 'M18 20V10M12 20V4M6 20v-6',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68 1.65 1.65 0 0 0 10 3.17V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.34.36.65.6.9.3.2.65.32 1 .32H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  db: 'M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3zM21 12c0 1.66-4 3-9 3s-9-1.34-9-3M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5',
  plus: 'M12 5v14M5 12h14', search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35',
  edit: 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z',
  trash: 'M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  x: 'M18 6 6 18M6 6l12 12', menu: 'M3 12h18M3 6h18M3 18h18', logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3', printer: 'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z',
  in: 'M12 5v14M19 12l-7 7-7-7', out: 'M12 19V5M5 12l7-7 7 7', adjust: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  return: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-1', receive: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  money: 'M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', alert: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2', check: 'M20 6 9 17l-5-5', layers: 'M12 2 2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  key: 'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4',
  barcode: 'M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14', refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  tag: 'M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82zM7 7h.01', upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
};
export const icon = (name, size = 18) => raw(`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`);

/* ---------------- Toasts ---------------- */
export function toast(msg, type = 'success', ms = 3500) {
  const root = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = String(html`${icon(type === 'error' ? 'alert' : 'check')}<span>${msg}</span>`);
  root.appendChild(el);
  setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 300); }, ms);
}
export function showError(e) { toast(e?.message || String(e), 'error', 6000); }

/* ---------------- Modals ---------------- */
export function modal({ title, body, size = 'md', footer, onMount, dismissable = true }) {
  const root = $('#modals');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = String(html`<div class="modal modal-${size}" role="dialog" aria-modal="true" aria-label="${title}">
    <header class="modal-head"><h3>${title}</h3>${dismissable ? html`<button class="icon-btn" data-close aria-label="إغلاق">${icon('x')}</button>` : ''}</header>
    <div class="modal-body">${body}</div>
    ${footer ? html`<footer class="modal-foot">${footer}</footer>` : ''}
  </div>`);
  root.appendChild(wrap);
  document.body.classList.add('no-scroll');
  const close = () => { wrap.remove(); if (!$('#modals').children.length) document.body.classList.remove('no-scroll'); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && dismissable && wrap === root.lastElementChild) close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
  });
  const m = { el: wrap.querySelector('.modal'), close, setBody(b) { wrap.querySelector('.modal-body').innerHTML = String(b); } };
  setTimeout(() => { const f = wrap.querySelector('input:not([type=hidden]):not([readonly]),select,textarea'); if (f && window.innerWidth > 700) f.focus(); }, 30);
  onMount?.(m);
  return m;
}
export function confirmDialog({ title = 'تأكيد', message, confirmText = 'تأكيد', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title, size: 'sm',
      body: html`<p class="confirm-msg">${message}</p>`,
      footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${confirmText}</button>`,
    });
    m.el.querySelector('[data-ok]').addEventListener('click', () => { done = true; m.close(); resolve(true); });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); if (!done) resolve(false); } });
    obs.observe($('#modals'), { childList: true });
  });
}

/* ---------------- Forms ---------------- */
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'number') o[el.name] = el.value === '' ? null : Number(el.value);
    else if (el.tagName === 'SELECT' && el.dataset.num !== undefined) o[el.name] = el.value === '' ? null : Number(el.value);
    else o[el.name] = el.value;
  }
  return o;
}
export function fieldErrors(form, err) {
  $$('.field-error', form).forEach((x) => x.remove());
  $$('.invalid', form).forEach((x) => x.classList.remove('invalid'));
  if (!err?.details) return;
  for (const [k, msg] of Object.entries(err.details)) {
    const el = form.elements[k];
    if (!el || !el.closest) continue;
    el.classList.add('invalid');
    const e = document.createElement('small'); e.className = 'field-error'; e.textContent = msg;
    el.closest('.field')?.appendChild(e);
  }
}
/** Wrap an async submit with button busy-state & error display; prevents double submit. */
export async function busy(btn, fn) {
  if (btn?.disabled) return;
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  try { return await fn(); }
  finally { if (btn) { btn.disabled = false; btn.classList.remove('loading'); btn.innerHTML = label; } }
}
export const opt = (v, label, sel) => html`<option value="${v}" ${String(sel ?? '') === String(v) ? raw('selected') : ''}>${label}</option>`;
export const field = (label, control, { cls = '', hint, required } = {}) =>
  html`<label class="field ${cls}"><span class="lbl">${label}${required ? html`<b class="req">*</b>` : ''}</span>${control}${hint ? html`<small class="hint">${hint}</small>` : ''}</label>`;

/* ---------------- Tables ---------------- */
export function table(columns, rows, { empty = 'لا توجد بيانات', rowAttr, foot, mobile = true } = {}) {
  if (!rows?.length) return html`<div class="empty">${icon('layers', 36)}<p>${empty}</p></div>`;
  return html`<div class="table-wrap"><table class="tbl ${mobile ? raw("stack-mobile") : ""}">
    <thead><tr>${columns.map((c) => html`<th class="${c.cls || ''}">${c.label}</th>`)}</tr></thead>
    <tbody>${rows.map((r) => html`<tr ${rowAttr ? raw(rowAttr(r)) : ''}>${columns.map((c) => html`<td class="${c.cls || ''}" data-label="${c.label}">${c.render ? c.render(r) : r[c.key] ?? '—'}</td>`)}</tr>`)}</tbody>
    ${foot ? html`<tfoot>${foot}</tfoot>` : ''}
  </table></div>`;
}
export function pager(total, page, limit) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return html`<div class="pager"><span class="muted">${fmtNum(total)} سجل</span></div>`;
  const btn = (p, label, dis) => html`<button class="btn btn-sm btn-ghost" data-page="${p}" ${dis ? raw('disabled') : ''}>${label}</button>`;
  return html`<div class="pager"><span class="muted">${fmtNum(total)} سجل — صفحة ${page} من ${pages}</span>
    <div class="pager-btns">${btn(1, '«', page === 1)}${btn(page - 1, 'السابق', page === 1)}${btn(page + 1, 'التالي', page === pages)}${btn(pages, '»', page === pages)}</div></div>`;
}
export function debounce(fn, ms = 300) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/* ---------------- Charts (SVG) ---------------- */
export const PALETTE = ['#2563eb', '#0d9488', '#d97706', '#db2777', '#7c3aed', '#059669', '#dc2626', '#0891b2'];
export function barChart(series, labels, { height = 220, colors = ['#0d9488', '#e11d48'], names = [] } = {}) {
  const W = 640; const H = height; const P = { t: 14, r: 12, b: 34, l: 44 };
  const max = Math.max(1, ...series.flat());
  const nice = niceMax(max);
  const n = labels.length; const groupW = (W - P.l - P.r) / n; const bw = Math.min(16, (groupW - 6) / series.length);
  let bars = ''; let grid = '';
  for (let i = 0; i <= 4; i++) {
    const y = P.t + (H - P.t - P.b) * (i / 4);
    grid += `<line x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}" class="grid"/><text x="${P.l - 6}" y="${y + 4}" class="axis" text-anchor="end">${esc(fmtNum(nice * (1 - i / 4)))}</text>`;
  }
  labels.forEach((lb, i) => {
    const gx = P.l + groupW * i + (groupW - bw * series.length) / 2;
    series.forEach((s, k) => {
      const h = ((H - P.t - P.b) * (s[i] || 0)) / nice;
      bars += `<rect x="${gx + k * bw}" y="${H - P.b - h}" width="${bw - 2}" height="${Math.max(h, 0)}" rx="3" fill="${colors[k]}"><title>${esc(names[k] || '')} ${esc(lb)}: ${esc(fmtNum(s[i]))}</title></rect>`;
    });
    if (n <= 16 || i % 2 === 0) bars += `<text x="${P.l + groupW * i + groupW / 2}" y="${H - 12}" class="axis" text-anchor="middle">${esc(lb)}</text>`;
  });
  const legend = names.length ? `<div class="legend">${names.map((nm, k) => `<span><i style="background:${colors[k]}"></i>${esc(nm)}</span>`).join('')}</div>` : '';
  return raw(`<svg viewBox="0 0 ${W} ${H}" class="chart" direction="ltr" role="img">${grid}${bars}</svg>${legend}`);
}
export function hbarChart(items, { valueFmt = fmtNum, color = '#2563eb' } = {}) {
  if (!items.length) return html`<div class="empty sm">لا توجد بيانات</div>`;
  const max = Math.max(1, ...items.map((x) => x.value));
  return html`<div class="hbars">${items.map((x, i) => html`<div class="hbar"><div class="hbar-label" title="${x.label}">${x.label}</div>
    <div class="hbar-track"><div class="hbar-fill" style="width:${Math.max(2, (x.value / max) * 100).toFixed(1)}%;background:${x.color || PALETTE[i % PALETTE.length] || color}"></div></div>
    <div class="hbar-val">${valueFmt(x.value)}</div></div>`)}</div>`;
}
export function donut(items, { valueFmt = fmtNum, center = '' } = {}) {
  const total = items.reduce((a, x) => a + x.value, 0);
  if (!total) return html`<div class="empty sm">لا توجد بيانات</div>`;
  let a0 = -Math.PI / 2; let paths = '';
  const R = 80; const r = 52; const C = 90;
  items.forEach((x, i) => {
    const frac = x.value / total; const a1 = a0 + frac * Math.PI * 2;
    const large = frac > 0.5 ? 1 : 0;
    const p = (ang, rad) => `${(C + rad * Math.cos(ang)).toFixed(2)} ${(C + rad * Math.sin(ang)).toFixed(2)}`;
    if (frac >= 0.9999) paths += `<circle cx="${C}" cy="${C}" r="${(R + r) / 2}" fill="none" stroke="${PALETTE[i % 8]}" stroke-width="${R - r}"/>`;
    else paths += `<path d="M${p(a0, R)} A${R} ${R} 0 ${large} 1 ${p(a1, R)} L${p(a1, r)} A${r} ${r} 0 ${large} 0 ${p(a0, r)}Z" fill="${PALETTE[i % 8]}"><title>${esc(x.label)}: ${esc(valueFmt(x.value))}</title></path>`;
    a0 = a1;
  });
  return html`<div class="donut-wrap">${raw(`<svg viewBox="0 0 180 180" class="donut">${paths}<text x="90" y="86" text-anchor="middle" class="donut-c1">${esc(center)}</text><text x="90" y="106" text-anchor="middle" class="donut-c2">الإجمالي</text></svg>`)}
    <ul class="donut-legend">${items.map((x, i) => html`<li><i style="background:${PALETTE[i % 8]}"></i><span>${x.label}</span><b>${Math.round((x.value / total) * 100)}%</b></li>`)}</ul></div>`;
}
function niceMax(v) { const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }

/* ---------------- Product picker (search + barcode scan) ---------------- */
/**
 * Attach to an <input>. On pick → cb(product). Pressing Enter with an exact SKU/barcode (scanner) picks immediately.
 */
export function productPicker(input, { onPick, warehouseId = () => null }) {
  const box = document.createElement('div');
  box.className = 'picker-list'; box.hidden = true;
  input.parentElement.classList.add('picker'); input.parentElement.appendChild(box);
  input.setAttribute('autocomplete', 'off');
  let items = []; let active = -1; let seq = 0;
  const render = () => {
    box.innerHTML = String(items.length ? html`${items.map((p, i) => html`<button type="button" class="picker-item ${i === active ? 'active' : ''}" data-i="${i}">
      <span><b>${p.name}</b><small class="muted"> ${p.sku}${p.barcode ? ' · ' + p.barcode : ''}</small></span><span class="badge ${p.qty > 0 ? 'badge-green' : 'badge-red'}">${fmtNum(p.qty)}</span></button>`)}` : html`<div class="picker-empty">لا توجد نتائج</div>`);
    box.hidden = false;
  };
  const search = debounce(async () => {
    const q = input.value.trim(); const my = ++seq;
    if (!q) { box.hidden = true; return; }
    try { const res = await api.get('/api/products/options', { q, warehouse_id: warehouseId() }); if (my !== seq) return; items = res; active = 0; render(); } catch { /* ignore */ }
  }, 200);
  const pick = (p) => { box.hidden = true; input.value = ''; items = []; onPick(p); };
  input.addEventListener('input', search);
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown' && items.length) { active = (active + 1) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && items.length) { active = (active - 1 + items.length) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim(); if (!q) return;
      const exact = items.find((p) => p.barcode === q || p.sku.toLowerCase() === q.toLowerCase());
      if (exact) return pick(exact);
      if (items[active] && !box.hidden) return pick(items[active]);
      try { const res = await api.get('/api/products/options', { q, warehouse_id: warehouseId() }); const ex = res.find((p) => p.barcode === q || p.sku.toLowerCase() === q.toLowerCase()) || (res.length === 1 ? res[0] : null); if (ex) pick(ex); else { items = res; render(); } } catch (err) { showError(err); }
    } else if (e.key === 'Escape') box.hidden = true;
  });
  box.addEventListener('mousedown', (e) => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); pick(items[Number(b.dataset.i)]); } });
  input.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 150));
}

/* ---------------- Shared lookups (cached per page load) ---------------- */
const cache = {};
export async function lookup(name, force = false) {
  const urls = { warehouses: '/api/warehouses', categories: '/api/categories', suppliers: '/api/suppliers' };
  if (!cache[name] || force) cache[name] = api.get(urls[name]).catch((e) => { delete cache[name]; throw e; });
  return cache[name];
}
export function invalidate(name) { delete cache[name]; }
export const activeWarehouses = async () => (await lookup('warehouses')).filter((w) => w.active);

export function pageHeader(title, subtitle, actions = '') {
  return html`<div class="page-head"><div><h1>${title}</h1>${subtitle ? html`<p class="muted">${subtitle}</p>` : ''}</div><div class="page-actions">${actions}</div></div>`;
}
