import { api, setCsrf, on, ApiError } from './api.js';
import { $, html, icon, state, can, toast, showError, modal, formData, busy, field, fieldErrors } from './ui.js';

const NAV = [
  { group: 'الرئيسية' },
  { path: 'dashboard', label: 'لوحة التحكم', icon: 'dashboard', perm: 'reports.read' },
  { path: 'alerts', label: 'التنبيهات', icon: 'bell', perm: 'reports.read' },
  { group: 'المخزون' },
  { path: 'products', label: 'المنتجات', icon: 'box', perm: 'products.read' },
  { path: 'operations', label: 'عمليات المخزون', icon: 'swap', perm: 'stock.move', alt: ['sales.return', 'stock.transfer'] },
  { path: 'movements', label: 'سجل الحركات', icon: 'clock', perm: 'reports.read' },
  { path: 'warehouses', label: 'المستودعات', icon: 'building', perm: 'warehouses.read' },
  { group: 'البيع والشراء' },
  { path: 'sales', label: 'المبيعات', icon: 'cart', perm: 'sales.read' },
  { path: 'purchases', label: 'المشتريات', icon: 'truck', perm: 'purchases.read' },
  { path: 'suppliers', label: 'الموردون', icon: 'users', perm: 'suppliers.read' },
  { group: 'التحليل' },
  { path: 'reports', label: 'التقارير', icon: 'chart', perm: 'reports.read' },
  { group: 'الإدارة' },
  { path: 'users', label: 'المستخدمون والصلاحيات', icon: 'key', perm: 'users.manage' },
  { path: 'audit', label: 'سجل التدقيق', icon: 'shield', perm: 'audit.read' },
  { path: 'backup', label: 'النسخ الاحتياطي', icon: 'db', perm: 'backup.manage' },
  { path: 'settings', label: 'الإعدادات', icon: 'settings', perm: 'settings.manage' },
];
const PAGES = {
  dashboard: () => import('./pages/dashboard.js'), alerts: () => import('./pages/alerts.js'),
  products: () => import('./pages/products.js'), operations: () => import('./pages/operations.js'),
  movements: () => import('./pages/movements.js'), warehouses: () => import('./pages/warehouses.js'),
  sales: () => import('./pages/sales.js'), purchases: () => import('./pages/purchases.js'),
  suppliers: () => import('./pages/suppliers.js'), reports: () => import('./pages/reports.js'),
  users: () => import('./pages/admin.js'), audit: () => import('./pages/admin.js'), backup: () => import('./pages/admin.js'),
  settings: () => import('./pages/admin.js'), account: () => import('./pages/admin.js'),
};
const navAllowed = (n) => can(n.perm) || (n.alt || []).some(can);

/* ---------------- Boot ---------------- */
async function boot() {
  on('unauthorized', () => showLogin('انتهت الجلسة، يرجى تسجيل الدخول مجدداً'));
  on('mustChangePassword', () => forcePasswordChange());
  $('#login-form').addEventListener('submit', onLogin);
  $('#setup-form').addEventListener('submit', onSetup);
  try {
    const me = await api.get('/api/auth/me');
    startSession(me);
  } catch {
    const st = await api.get('/api/setup/status').catch(() => ({ needs_setup: false }));
    if (st.needs_setup) showSetup(st); else showLogin();
  }
  $('#boot').remove();
}

function showLogin(msg = '') {
  state.user = null;
  $('#app').hidden = true;
  $('#modals').innerHTML = '';
  $('#login-screen').hidden = false;
  $('#login-msg').textContent = msg;
  $('#login-form [name=username]').focus();
}

function showSetup(st) {
  $('#app').hidden = true; $('#login-screen').hidden = true;
  $('#setup-screen').hidden = false;
  $('#setup-token-field').hidden = !st.token_required;
  $('#setup-form [name=company_name]').focus();
}

async function onSetup(e) {
  e.preventDefault();
  const f = e.target; const btn = f.querySelector('button[type=submit]');
  const msg = $('#setup-msg'); msg.textContent = '';
  const d = formData(f);
  if (d.password !== d.confirm) { msg.textContent = 'كلمتا المرور غير متطابقتين'; f.confirm.focus(); return; }
  delete d.confirm;
  await busy(btn, async () => {
    try {
      const res = await api.post('/api/setup', d);
      setCsrf(res.csrf);
      const me = await api.get('/api/auth/me');
      f.reset();
      $('#setup-screen').hidden = true;
      location.hash = '#/dashboard';
      startSession(me);
      toast('تم إعداد النظام بنجاح. مرحباً بك!');
    } catch (err) {
      fieldErrors(f, err);
      msg.textContent = err.message;
      if (err.status === 409) setTimeout(() => { $('#setup-screen').hidden = true; showLogin(err.message); }, 1500);
    }
  });
}

async function onLogin(e) {
  e.preventDefault();
  const f = e.target; const btn = f.querySelector('button');
  $('#login-msg').textContent = '';
  await busy(btn, async () => {
    try {
      const d = formData(f);
      if (!d.username || !d.password) throw new ApiError(400, 'أدخل اسم المستخدم وكلمة المرور');
      const res = await api.post('/api/auth/login', d);
      setCsrf(res.csrf);
      const me = await api.get('/api/auth/me').catch(() => ({ user: res.user, csrf: res.csrf, settings: {} }));
      f.reset();
      startSession(me);
    } catch (err) { $('#login-msg').textContent = err.message; }
  });
}

function startSession(me) {
  state.user = me.user; state.settings = me.settings || {}; state.currency = me.settings?.currency || 'ر.س';
  setCsrf(me.csrf);
  $('#login-screen').hidden = true;
  $('#app').hidden = false;
  $('#company-name').textContent = state.settings.company_name || '';
  $('#user-name').textContent = me.user.full_name;
  $('#user-role').textContent = me.user.role_label;
  $('#avatar').textContent = (me.user.full_name || '?').trim().charAt(0);
  renderNav();
  if (me.user.must_change_password) { forcePasswordChange(); return; }
  if (!location.hash || location.hash === '#/') location.hash = '#/' + (NAV.find((n) => n.path && navAllowed(n))?.path || 'account');
  else route();
  refreshBell();
}

function renderNav() {
  const items = [];
  let pendingGroup = null;
  for (const n of NAV) {
    if (n.group) { pendingGroup = n.group; continue; }
    if (!navAllowed(n)) continue;
    if (pendingGroup) { items.push(html`<div class="nav-group">${pendingGroup}</div>`); pendingGroup = null; }
    items.push(html`<a href="#/${n.path}" data-path="${n.path}" class="nav-link">${icon(n.icon)}<span>${n.label}</span>${n.path === 'alerts' ? html`<span class="nav-count" id="nav-alerts" hidden></span>` : ''}</a>`);
  }
  $('#nav').innerHTML = String(html`${items}`);
  $('#menu-btn').innerHTML = String(icon('menu', 22));
  $('#bell').innerHTML = String(html`${icon('bell', 20)}<span class="bell-count" id="bell-count" hidden></span>`);
}

export async function refreshBell() {
  if (!can('reports.read')) return;
  try {
    const { count } = await api.get('/api/alerts/count');
    for (const id of ['#bell-count', '#nav-alerts']) { const el = $(id); if (el) { el.hidden = !count; el.textContent = count > 99 ? '99+' : count; } }
  } catch { /* ignore */ }
}

function forcePasswordChange() {
  if ($('#force-pw')) return;
  const m = modal({
    title: 'تغيير كلمة المرور مطلوب', dismissable: false,
    body: html`<form id="force-pw" novalidate><p class="muted">لحماية حسابك يجب تعيين كلمة مرور جديدة قبل المتابعة (8 أحرف على الأقل وتحتوي على حروف وأرقام).</p>
      ${field('كلمة المرور الحالية', html`<input type="password" name="current_password" required autocomplete="current-password" dir="ltr">`)}
      ${field('كلمة المرور الجديدة', html`<input type="password" name="new_password" required autocomplete="new-password" dir="ltr">`)}
      ${field('تأكيد كلمة المرور', html`<input type="password" name="confirm" required autocomplete="new-password" dir="ltr">`)}
      <div class="form-actions"><button class="btn btn-primary" type="submit">حفظ والمتابعة</button></div></form>`,
  });
  const f = m.el.querySelector('form');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    if (d.new_password !== d.confirm) { toast('كلمتا المرور غير متطابقتين', 'error'); return; }
    await busy(f.querySelector('button'), async () => {
      try {
        await api.post('/api/auth/change-password', { current_password: d.current_password, new_password: d.new_password });
        state.user.must_change_password = false;
        m.close(); toast('تم تغيير كلمة المرور بنجاح');
        if (!location.hash || location.hash === '#/') location.hash = '#/dashboard'; else route();
      } catch (err) { fieldErrors(f, err); showError(err); }
    });
  });
}

/* ---------------- Router ---------------- */
let renderSeq = 0;
async function route() {
  if (!state.user) return;
  const hash = location.hash.replace(/^#\/?/, '');
  const [pathPart, qs] = hash.split('?');
  const segs = pathPart.split('/').filter(Boolean);
  const page = segs[0] || 'dashboard';
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  document.querySelectorAll('.nav-link').forEach((a) => a.classList.toggle('active', a.dataset.path === page));
  closeSidebar();
  // fresh element per navigation so page-level listeners never accumulate
  const old = $('#view'); const view = old.cloneNode(false); old.replaceWith(view);
  const my = ++renderSeq;
  const loader = PAGES[page];
  if (!loader) { view.innerHTML = String(html`<div class="empty">${icon('alert', 36)}<p>الصفحة غير موجودة</p></div>`); return; }
  const navItem = NAV.find((n) => n.path === page);
  if (navItem && !navAllowed(navItem)) { view.innerHTML = String(html`<div class="empty">${icon('shield', 36)}<p>ليست لديك صلاحية للوصول إلى هذه الصفحة</p></div>`); return; }
  view.innerHTML = '<div class="page-loading"><div class="spinner"></div></div>';
  try {
    const mod = await loader();
    if (my !== renderSeq) return;
    await mod.render(view, { page, id: segs[1], sub: segs[2], query, isCurrent: () => my === renderSeq });
    view.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (err) {
    if (my !== renderSeq) return;
    if (err?.status === 401 || err?.status === 428) return;
    console.error(err);
    view.innerHTML = String(html`<div class="empty">${icon('alert', 36)}<p>${err.message || 'حدث خطأ'}</p><button class="btn btn-ghost" id="retry">إعادة المحاولة</button></div>`);
    $('#retry')?.addEventListener('click', route);
  }
}
export const reload = route;
window.addEventListener('hashchange', route);

/* ---------------- Shell interactions ---------------- */
function closeSidebar() { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show'); }
document.addEventListener('click', (e) => {
  if (e.target.closest('#menu-btn')) { $('#sidebar').classList.add('open'); $('#scrim').classList.add('show'); }
  else if (e.target.closest('#scrim')) closeSidebar();
  if (e.target.closest('#user-btn')) $('#user-dropdown').hidden = !$('#user-dropdown').hidden;
  else if (!e.target.closest('#user-dropdown')) { const d = $('#user-dropdown'); if (d) d.hidden = true; }
  if (e.target.closest('#logout-btn')) {
    api.post('/api/auth/logout').catch(() => {}).finally(() => { location.hash = ''; showLogin(); });
  }
  if (e.target.closest('#user-dropdown a')) $('#user-dropdown').hidden = true;
});
$('#global-search')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const q = e.target.value.trim();
    location.hash = '#/products' + (q ? '?q=' + encodeURIComponent(q) : '');
    e.target.value = '';
  }
});
setInterval(() => { if (state.user && !document.hidden) refreshBell(); }, 120000);

boot();
