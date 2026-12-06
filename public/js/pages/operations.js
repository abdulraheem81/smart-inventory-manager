import { api } from '../api.js';
import { html, icon, $, $$, pageHeader, can, toast, showError, busy, field, opt, activeWarehouses, modal, table, fmtNum, moveBadge, qtyCell } from '../ui.js';
import { linesEditor } from './lines.js';
import { refreshBell } from '../app.js';

const OPS = [
  { key: 'IN', label: 'إدخال كميات', icon: 'in', perm: 'stock.move', desc: 'إضافة كميات واردة إلى المستودع (توريد مباشر، إنتاج، هدايا موردين…).', reasons: ['توريد مباشر', 'إنتاج داخلي', 'استلام عينات', 'تصحيح إدخال'] },
  { key: 'OUT', label: 'إخراج كميات', icon: 'out', perm: 'stock.move', desc: 'صرف كميات من المستودع لغير البيع (استهلاك داخلي، تالف، مفقود، عينات).', reasons: ['استهلاك داخلي', 'تالف', 'منتهي الصلاحية', 'مفقود', 'عينات مجانية'] },
  { key: 'ADJUST', label: 'تسوية جرد', icon: 'adjust', perm: 'stock.adjust', desc: 'أدخل الكمية الفعلية المعدودة وسيحسب النظام الفرق ويسجله كحركة تسوية.', reasons: ['جرد دوري', 'جرد سنوي', 'تصحيح خطأ إدخال'] },
  { key: 'TRANSFER', label: 'نقل بين المستودعات', icon: 'swap', perm: 'stock.transfer', desc: 'نقل كميات من مستودع إلى آخر — يُسجل صادر ووارد بنفس رقم المرجع.', reasons: ['تزويد فرع', 'إعادة توزيع', 'تجميع مخزون'] },
  { key: 'RETURN_IN', label: 'مرتجع من عميل', icon: 'return', perm: 'sales.return', desc: 'إرجاع بضاعة من عميل إلى المخزون. للإرجاع على فاتورة محددة استخدم صفحة المبيعات.', reasons: ['عيب مصنعي', 'عدم مطابقة', 'رغبة العميل'] },
  { key: 'RETURN_OUT', label: 'مرتجع إلى مورد', icon: 'receive', perm: 'stock.move', desc: 'إعادة بضاعة إلى المورد وخصمها من المخزون.', reasons: ['بضاعة معيبة', 'خطأ في التوريد', 'انتهاء صلاحية'] },
];

export async function render(view, { query }) {
  const ops = OPS.filter((o) => can(o.perm) || (o.key === 'RETURN_IN' && can('stock.move')));
  let current = ops.find((o) => o.key === query.type) || ops[0];
  const whs = await activeWarehouses();
  if (!whs.length) { view.innerHTML = String(html`<div class="empty"><p>لا توجد مستودعات نشطة. أضف مستودعاً أولاً.</p></div>`); return; }
  let prefill = null;
  if (query.product) { try { const p = await api.get('/api/products/' + query.product); prefill = p; } catch { /* ignore */ } }

  view.innerHTML = String(html`${pageHeader('عمليات المخزون', 'كل تغيير في الرصيد يُسجل كحركة بسببها وتاريخها ووقتها والمستخدم المنفذ', html`<a class="btn btn-ghost" href="#/movements">${icon('clock')} سجل الحركات</a>`)}
    <div class="tabs">${ops.map((o) => html`<button class="tab" data-op="${o.key}">${icon(o.icon, 16)} ${o.label}</button>`)}</div>
    <div id="op-form"></div>`);

  const draw = () => {
    $$('.tab', view).forEach((t) => t.classList.toggle('active', t.dataset.op === current.key));
    const o = current; const isTransfer = o.key === 'TRANSFER'; const isAdjust = o.key === 'ADJUST';
    const formEl = $('#op-form', view);
    formEl.innerHTML = String(html`<div class="card"><div class="card-body">
      <p class="muted" style="margin-top:0">${o.desc}</p>
      <form id="opf" novalidate><div class="form-grid cols-3">
        ${isTransfer
          ? html`${field('من مستودع', html`<select name="from_warehouse_id" data-num>${whs.map((w) => opt(w.id, w.name))}</select>`, { required: true })}
                 ${field('إلى مستودع', html`<select name="to_warehouse_id" data-num>${whs.map((w, i) => opt(w.id, w.name, whs[Math.min(1, whs.length - 1)].id))}</select>`, { required: true })}`
          : field('المستودع', html`<select name="warehouse_id" data-num>${whs.map((w) => opt(w.id, w.name))}</select>`, { required: true })}
        ${field('سبب الحركة', html`<input name="reason" list="reasons" required maxlength="500" placeholder="اختر أو اكتب السبب"><datalist id="reasons">${o.reasons.map((r) => html`<option value="${r}">`)}</datalist>`, { required: true, cls: isTransfer ? '' : 'span-2' })}
      </div>
      <h3 style="margin:20px 0 10px">الأصناف</h3>
      <div id="lines"></div>
      <div class="form-actions"><button type="button" class="btn btn-ghost" id="clear">مسح</button><button type="submit" class="btn btn-primary" id="submit">${icon('check')} تنفيذ ${o.label}</button></div>
      </form></div></div>`);
    const f = $('#opf', formEl);
    const whSel = () => Number((isTransfer ? f.from_warehouse_id : f.warehouse_id).value);
    const fields = isAdjust
      ? [{ key: 'counted_qty', label: 'الكمية الفعلية (المعدودة)', min: 0, default: (p) => p.qty }]
      : [{ key: 'qty', label: 'الكمية', min: 0, default: () => 1 }, ...(o.key === 'IN' ? [{ key: 'unit_cost', label: 'تكلفة الوحدة', min: 0, step: '0.01', default: (p) => p.avg_cost || p.purchase_price }] : [])];
    const ed = linesEditor($('#lines', formEl), { fields, showStock: true, warehouseId: whSel, mergeIncrement: !isAdjust });
    const refreshQty = async () => {
      for (const l of ed.lines) {
        try { const res = await api.get('/api/products/options', { q: l.product.sku, warehouse_id: whSel() }); const m = res.find((x) => x.id === l.product.id); if (m) l.product.qty = m.qty; } catch { /* */ }
        if (isAdjust) l.counted_qty = l.product.qty;
      }
      ed.redraw();
    };
    (isTransfer ? f.from_warehouse_id : f.warehouse_id).addEventListener('change', refreshQty);
    if (prefill) {
      const p = prefill; prefill = null;
      api.get('/api/products/options', { q: p.sku, warehouse_id: whSel() }).then((r) => { const m = r.find((x) => x.id === p.id); if (m) ed.add(m); }).catch(() => {});
    }
    $('#clear', formEl).addEventListener('click', () => { ed.clear(); f.reason.value = ''; });
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('#submit', formEl), async () => {
        const head = Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, k.endsWith('_id') ? Number(v) : v]));
        if (!ed.lines.length) { toast('أضف صنفاً واحداً على الأقل', 'error'); return; }
        if (!head.reason?.trim()) { toast('سبب الحركة مطلوب', 'error'); f.reason.focus(); return; }
        const items = ed.items((l) => ({ product_id: l.product.id, ...Object.fromEntries(fields.map((x) => [x.key, l[x.key]])) }));
        try {
          let res;
          if (isTransfer) res = await api.post('/api/stock/transfer', { ...head, items }, { idempotent: true });
          else if (isAdjust) res = await api.post('/api/stock/adjust', { ...head, items }, { idempotent: true });
          else res = await api.post('/api/stock/movements', { ...head, type: o.key, items }, { idempotent: true });
          showResult(res, o.label);
          ed.clear(); f.reason.value = ''; refreshBell();
        } catch (err) { showError(err); }
      });
    });
  };
  view.addEventListener('click', (e) => {
    const t = e.target.closest('[data-op]'); if (!t) return;
    current = OPS.find((o) => o.key === t.dataset.op); draw();
  });
  draw();
}

function showResult(res, label) {
  const movs = res.movements || (res.transfers || res.adjustments || []).flatMap((x) => x.movements);
  modal({
    title: `تم تنفيذ ${label} بنجاح`, size: 'lg',
    body: html`<div class="callout ok">${icon('check')}<div>رقم المرجع: <b class="mono" dir="ltr">${res.ref_no}</b> — تم تسجيل ${movs.length} حركة في سجل المخزون.</div></div>
      ${table([
        { label: 'النوع', render: (m) => moveBadge(m.type) },
        { label: 'المنتج', render: (m) => html`<a href="#/products/${m.product_id}" data-close>${m.product_name}</a>` },
        { label: 'المستودع', key: 'warehouse_name' },
        { label: 'التغير', cls: 'n', render: (m) => qtyCell(m.qty_change) },
        { label: 'قبل', cls: 'n', render: (m) => fmtNum(m.qty_before) },
        { label: 'بعد', cls: 'n', render: (m) => html`<b>${fmtNum(m.qty_after)}</b>` },
      ], movs, { mobile: false })}`,
    footer: html`<a class="btn btn-ghost" href="#/movements?q=${res.ref_no}" data-close>عرض في السجل</a><button class="btn btn-primary" data-close>متابعة</button>`,
  });
  toast('تم تسجيل العملية');
}
