import { api, download } from '../api.js';
import { html, raw, icon, $, fmtDateTime, table, pager, pageHeader, modal, confirmDialog, toast, showError, formData, fieldErrors, busy, field, opt, badge, debounce, state } from '../ui.js';
import { reload } from '../app.js';

export function render(view, ctx) {
  return ({ users, audit, backup, settings, account })[ctx.page](view, ctx);
}

/* ---------------- Users ---------------- */
const PERM_LABELS = {
  '*': 'كل الصلاحيات', 'products.read': 'عرض المنتجات', 'products.write': 'إضافة/تعديل المنتجات', 'products.delete': 'حذف المنتجات',
  'stock.move': 'إدخال وإخراج', 'stock.adjust': 'تسوية الجرد', 'stock.transfer': 'النقل بين المستودعات', 'sales.read': 'عرض المبيعات',
  'sales.create': 'تسجيل المبيعات', 'sales.return': 'مرتجعات العملاء', 'purchases.read': 'عرض المشتريات', 'purchases.write': 'أوامر الشراء والفواتير',
  'purchases.receive': 'استلام البضاعة', 'payments.write': 'تسجيل المدفوعات', 'suppliers.read': 'عرض الموردين', 'suppliers.write': 'إدارة الموردين',
  'warehouses.read': 'عرض المستودعات', 'warehouses.write': 'إدارة المستودعات', 'reports.read': 'التقارير', 'reports.financial': 'التقارير المالية والتكاليف',
  'audit.read': 'سجل التدقيق',
};
async function users(view) {
  const [list, roles] = await Promise.all([api.get('/api/users'), api.get('/api/roles')]);
  view.innerHTML = String(html`${pageHeader('المستخدمون والصلاحيات', 'إدارة حسابات الدخول وأدوار المستخدمين', html`<button class="btn btn-primary" id="add">${icon('plus')} مستخدم جديد</button>`)}
    <div class="card" style="margin-bottom:18px">${table([
      { label: 'المستخدم', render: (u) => html`<b>${u.full_name}</b><br><small class="muted" dir="ltr">${u.username}</small>` },
      { label: 'الدور', render: (u) => badge(u.role_label, u.role === 'admin' ? 'indigo' : 'blue') },
      { label: 'الحالة', render: (u) => (u.active ? badge('نشط', 'green') : badge('موقوف', 'red')) },
      { label: 'آخر دخول', render: (u) => html`<span class="small">${fmtDateTime(u.last_login_at)}</span>` },
      { label: '', render: (u) => html`<div class="actions"><button class="btn btn-sm btn-ghost" data-edit="${u.id}">${icon('edit', 15)} تعديل</button></div>` },
    ], list)}</div>
    <div class="card"><div class="card-head"><h2>الأدوار وصلاحياتها</h2></div><div class="card-body flush">${table([
      { label: 'الدور', render: (r) => html`<b>${r.label}</b>` },
      { label: 'الصلاحيات', render: (r) => html`<div class="perm-list">${r.perms.map((p) => badge(PERM_LABELS[p] || p, p === '*' ? 'indigo' : 'gray'))}</div>` },
    ], roles, { mobile: false })}</div></div>`);
  const form = (u) => {
    const m = modal({
      title: u ? `تعديل المستخدم ${u.username}` : 'مستخدم جديد',
      body: html`<form id="uf" novalidate><div class="form-grid">
        ${u ? '' : field('اسم المستخدم (للدخول)', html`<input name="username" required dir="ltr" maxlength="40" autocomplete="off">`, { required: true, hint: 'حروف لاتينية وأرقام و . _ -' })}
        ${field('الاسم الكامل', html`<input name="full_name" value="${u?.full_name ?? ''}" required maxlength="100">`, { required: true })}
        ${field('الدور', html`<select name="role">${roles.map((r) => opt(r.key, r.label, u?.role ?? 'storekeeper'))}</select>`, { required: true })}
        ${field(u ? 'إعادة تعيين كلمة المرور' : 'كلمة المرور المؤقتة', html`<input name="password" type="password" ${u ? '' : raw('required')} dir="ltr" autocomplete="new-password">`, { required: !u, hint: u ? 'اتركه فارغاً للإبقاء على كلمة المرور الحالية' : 'سيُطلب من المستخدم تغييرها عند أول دخول' })}
        ${u ? html`<label class="check span-all"><input type="checkbox" name="active" ${u.active ? raw('checked') : ''}> الحساب نشط</label>` : ''}
      </div></form>`,
      footer: html`<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="save">حفظ</button>`,
    });
    const f = $('#uf', m.el);
    $('#save', m.el).addEventListener('click', () => busy($('#save', m.el), async () => {
      const d = formData(f);
      if (u && !d.password) delete d.password;
      try { if (u) await api.put('/api/users/' + u.id, d); else await api.post('/api/users', d); m.close(); toast('تم الحفظ'); reload(); } catch (err) { fieldErrors(f, err); showError(err); }
    }));
  };
  $('#add', view).addEventListener('click', () => form(null));
  view.addEventListener('click', (e) => { const b = e.target.closest('[data-edit]'); if (b) form(list.find((u) => u.id === Number(b.dataset.edit))); });
}

/* ---------------- Audit ---------------- */
const ACTIONS = {
  login: 'تسجيل دخول', login_failed: 'محاولة دخول فاشلة', logout: 'تسجيل خروج', create: 'إنشاء', update: 'تعديل', delete: 'حذف', archive: 'أرشفة',
  stock_in: 'إدخال مخزون', stock_out: 'إخراج مخزون', stock_return_in: 'مرتجع عميل', stock_return_out: 'مرتجع مورد', stock_transfer: 'نقل مخزون', stock_adjust: 'تسوية جرد',
  receive: 'استلام مشتريات', return: 'مرتجع فاتورة', change_password: 'تغيير كلمة المرور', backup_create: 'نسخة احتياطية', backup_restore: 'استعادة نسخة',
  backup_restore_upload: 'استعادة من ملف', backup_download: 'تنزيل نسخة', backup_delete: 'حذف نسخة', export_xlsx: 'تصدير Excel', image_upload: 'رفع صورة', image_delete: 'حذف صورة',
  status_ordered: 'اعتماد أمر شراء', status_cancelled: 'إلغاء أمر شراء', status_draft: 'إرجاع لمسودة',
};
const ENTITIES = { product: 'منتج', category: 'تصنيف', warehouse: 'مستودع', supplier: 'مورد', movement: 'حركة مخزون', sale: 'فاتورة بيع', purchase_order: 'أمر شراء', invoice: 'فاتورة مورد', payment: 'دفعة', user: 'مستخدم', settings: 'إعدادات', backup: 'نسخة احتياطية', report: 'تقرير' };
async function audit(view) {
  const st = { q: '', entity: '', from: '', to: '', page: 1, limit: 50 };
  view.innerHTML = String(html`${pageHeader('سجل التدقيق', 'سجل غير قابل للحذف أو التعديل لكل العمليات الحساسة في النظام', html`<button class="btn btn-ghost" id="integrity">${icon('shield')} فحص سلامة الأرصدة</button>`)}
    <div id="int-res"></div>
    <div class="card"><div class="toolbar">
      <div class="search-input">${icon('search', 16)}<input type="search" id="q" placeholder="بحث في الإجراء أو التفاصيل"></div>
      <select id="ent"><option value="">كل الكيانات</option>${Object.entries(ENTITIES).map(([k, v]) => opt(k, v))}</select>
      <label class="row small">من <input type="date" id="from"></label><label class="row small">إلى <input type="date" id="to"></label>
    </div><div id="list"></div></div>`);
  const load = async () => {
    try {
      const res = await api.get('/api/audit', st);
      $('#list', view).innerHTML = String(html`${table([
        { label: 'التاريخ والوقت', render: (r) => html`<span class="small nowrap">${fmtDateTime(r.created_at)}</span>` },
        { label: 'المستخدم', render: (r) => r.username || '—' },
        { label: 'الإجراء', render: (r) => badge(ACTIONS[r.action] || r.action, r.action.includes('fail') || r.action.includes('delete') ? 'red' : r.action.startsWith('stock') ? 'teal' : 'gray') },
        { label: 'الكيان', render: (r) => html`${ENTITIES[r.entity] || r.entity || '—'} ${r.entity_id ? html`<small class="muted mono" dir="ltr">#${r.entity_id}</small>` : ''}` },
        { label: 'التفاصيل', render: (r) => (r.details ? html`<div class="audit-details" title="${r.details}">${r.details}</div>` : '—') },
        { label: 'IP', render: (r) => html`<small class="muted mono" dir="ltr">${r.ip || ''}</small>` },
      ], res.rows)}${pager(res.total, res.page, res.limit)}`);
    } catch (e) { showError(e); }
  };
  const set = (k, v) => { st[k] = v; st.page = 1; load(); };
  $('#q', view).addEventListener('input', debounce((e) => set('q', e.target.value.trim())));
  $('#ent', view).addEventListener('change', (e) => set('entity', e.target.value));
  $('#from', view).addEventListener('change', (e) => set('from', e.target.value));
  $('#to', view).addEventListener('change', (e) => set('to', e.target.value));
  view.addEventListener('click', (e) => { const pg = e.target.closest('[data-page]'); if (pg) { st.page = Number(pg.dataset.page); load(); } });
  $('#integrity', view).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try {
      const r = await api.get('/api/integrity');
      $('#int-res', view).innerHTML = String(r.ok
        ? html`<div class="callout ok">${icon('check')}<div>جميع الأرصدة مطابقة لسجل الحركات، ولا توجد أرصدة سالبة، وقاعدة البيانات سليمة. (${fmtDateTime(r.checked_at)})</div></div>`
        : html`<div class="callout danger">${icon('alert')}<div>تم العثور على ${r.mismatches.length} رصيد غير مطابق لسجل الحركات، ${r.negative} رصيد سالب. حالة قاعدة البيانات: ${r.integrity}</div></div>`);
    } catch (err) { showError(err); }
  }));
  await load();
}

/* ---------------- Backup ---------------- */
async function backup(view) {
  const list = await api.get('/api/backups');
  const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(2) + ' MB' : (b / 1024).toFixed(1) + ' KB');
  const kind = (n) => (n.includes('-auto-') ? badge('تلقائية', 'blue') : n.includes('pre-restore') ? badge('قبل الاستعادة', 'amber') : n.includes('uploaded') ? badge('مرفوعة', 'indigo') : badge('يدوية', 'green'));
  view.innerHTML = String(html`${pageHeader('النسخ الاحتياطي والاستعادة', 'نسخة تلقائية يومياً + نسخ يدوية في أي وقت', html`
      <label class="btn btn-ghost" style="cursor:pointer">${icon('upload')} استعادة من ملف<input type="file" id="up" accept=".db,.sqlite" hidden></label>
      <button class="btn btn-primary" id="create">${icon('db')} إنشاء نسخة الآن</button>`)}
    <div class="callout info">${icon('alert')}<div>النسخة الاحتياطية ملف واحد يحتوي على جميع البيانات (المنتجات، الصور، الحركات، المستخدمين، الإعدادات). يُنصح بتنزيل نسخة دورياً وحفظها في مكان آمن خارج الخادم. عند الاستعادة يُنشئ النظام تلقائياً نسخة من الوضع الحالي قبل الاستبدال.</div></div>
    <div class="card">${table([
      { label: 'الملف', render: (b) => html`<span class="mono small" dir="ltr">${b.name}</span>` },
      { label: 'النوع', render: (b) => kind(b.name) },
      { label: 'التاريخ', render: (b) => fmtDateTime(b.created_at) },
      { label: 'الحجم', cls: 'n', render: (b) => size(b.size) },
      { label: '', render: (b) => html`<div class="actions"><button class="icon-btn" data-dl="${b.name}" title="تنزيل">${icon('download')}</button>
        <button class="btn btn-sm btn-soft" data-restore="${b.name}">استعادة</button><button class="icon-btn danger" data-del="${b.name}" title="حذف">${icon('trash')}</button></div>` },
    ], list, { empty: 'لا توجد نسخ احتياطية بعد' })}</div>`);
  $('#create', view).addEventListener('click', (e) => busy(e.currentTarget, async () => { try { await api.post('/api/backups'); toast('تم إنشاء النسخة الاحتياطية'); reload(); } catch (err) { showError(err); } }));
  const afterRestore = (r) => {
    modal({ title: 'تمت الاستعادة بنجاح', dismissable: false, body: html`<p>تمت استعادة البيانات. تم حفظ نسخة من البيانات السابقة باسم <span class="mono" dir="ltr">${r.safety_backup}</span>.</p><p>سيُعاد تحميل النظام الآن، وقد تحتاج إلى تسجيل الدخول مجدداً.</p>`, footer: html`<button class="btn btn-primary" id="rl">متابعة</button>`, onMount: (m) => $('#rl', m.el).addEventListener('click', () => location.reload()) });
  };
  $('#up', view).addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    if (!await confirmDialog({ title: 'استعادة من ملف', message: `سيتم استبدال جميع البيانات الحالية بمحتوى الملف "${file.name}". هل أنت متأكد؟`, danger: true, confirmText: 'استعادة' })) return;
    try { const r = await api.upload('/api/backups/upload-restore', file); afterRestore(r); } catch (err) { showError(err); }
  });
  view.addEventListener('click', async (e) => {
    const dl = e.target.closest('[data-dl]'); if (dl) download(`/api/backups/${encodeURIComponent(dl.dataset.dl)}/download`);
    const rs = e.target.closest('[data-restore]');
    if (rs && await confirmDialog({ title: 'استعادة نسخة احتياطية', message: 'سيتم استبدال جميع البيانات الحالية ببيانات هذه النسخة. ستُحفظ نسخة من الوضع الحالي تلقائياً. متابعة؟', danger: true, confirmText: 'استعادة' })) {
      try { const r = await api.post(`/api/backups/${encodeURIComponent(rs.dataset.restore)}/restore`); afterRestore(r); } catch (err) { showError(err); }
    }
    const d = e.target.closest('[data-del]');
    if (d && await confirmDialog({ message: 'حذف هذه النسخة نهائياً؟', danger: true, confirmText: 'حذف' })) { try { await api.del(`/api/backups/${encodeURIComponent(d.dataset.del)}`); toast('تم الحذف'); reload(); } catch (err) { showError(err); } }
  });
}

/* ---------------- Settings ---------------- */
async function settings(view) {
  const s = await api.get('/api/settings');
  view.innerHTML = String(html`${pageHeader('الإعدادات', 'إعدادات المنشأة والنظام')}
    <div class="card" style="max-width:760px"><div class="card-body"><form id="stf" novalidate><div class="form-grid">
      ${field('اسم المنشأة', html`<input name="company_name" value="${s.company_name}" required maxlength="150">`, { required: true, hint: 'يظهر في التقارير والفواتير' })}
      ${field('رمز العملة', html`<input name="currency" value="${s.currency}" required maxlength="10">`, { required: true, hint: 'مثال: ر.س، د.إ، ر.ي، $' })}
      ${field('مدة الركود (أيام)', html`<input type="number" name="stagnant_days" value="${s.stagnant_days}" min="7" max="3650">`, { hint: 'المنتج الذي لم يُصرف منه خلال هذه المدة يعتبر راكداً' })}
      ${field('مدة الجلسة (ساعات)', html`<input type="number" name="session_hours" value="${s.session_hours}" min="1" max="720">`, { hint: 'تسجيل خروج تلقائي بعد هذه المدة' })}
      ${field('عدد النسخ التلقائية المحفوظة', html`<input type="number" name="backup_keep" value="${s.backup_keep}" min="1" max="365">`)}
    </div><div class="form-actions"><button class="btn btn-primary" id="save">${icon('check')} حفظ الإعدادات</button></div></form></div></div>`);
  const f = $('#stf', view);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('#save', view), async () => {
      try {
        const r = await api.put('/api/settings', formData(f));
        state.settings = { ...state.settings, ...r }; state.currency = r.currency;
        document.getElementById('company-name').textContent = r.company_name;
        toast('تم حفظ الإعدادات');
      } catch (err) { fieldErrors(f, err); showError(err); }
    });
  });
}

/* ---------------- Account ---------------- */
async function account(view) {
  const u = state.user;
  view.innerHTML = String(html`${pageHeader('حسابي', `${u.full_name} — ${u.role_label}`)}
    <div class="card" style="max-width:520px"><div class="card-head"><h2>تغيير كلمة المرور</h2></div><div class="card-body"><form id="cp" novalidate>
      ${field('كلمة المرور الحالية', html`<input type="password" name="current_password" required autocomplete="current-password" dir="ltr">`)}
      <div style="height:12px"></div>
      ${field('كلمة المرور الجديدة', html`<input type="password" name="new_password" required autocomplete="new-password" dir="ltr">`, { hint: '8 أحرف على الأقل وتحتوي على حروف وأرقام' })}
      <div style="height:12px"></div>
      ${field('تأكيد كلمة المرور الجديدة', html`<input type="password" name="confirm" required autocomplete="new-password" dir="ltr">`)}
      <div class="form-actions"><button class="btn btn-primary" id="save">تغيير كلمة المرور</button></div>
    </form></div></div>`);
  const f = $('#cp', view);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    if (d.new_password !== d.confirm) { toast('كلمتا المرور غير متطابقتين', 'error'); return; }
    busy($('#save', view), async () => {
      try { await api.post('/api/auth/change-password', { current_password: d.current_password, new_password: d.new_password }); f.reset(); toast('تم تغيير كلمة المرور، وتم إنهاء جلساتك الأخرى'); } catch (err) { fieldErrors(f, err); showError(err); }
    });
  });
}
