// Reusable line-items editor (product picker + per-line numeric fields) used by stock ops, sales and purchase orders.
import { html, icon, $, fmtNum, fmtMoney, productPicker, toast } from '../ui.js';

/**
 * @param {HTMLElement} el container
 * @param {object} o
 *   fields: [{ key, label, min, step, default(p), width }]
 *   warehouseId: () => id|null   (for showing available qty)
 *   showStock: bool, lineTotal: (line) => number|null, onChange: () => void
 */
export function linesEditor(el, o) {
  const lines = [];
  el.innerHTML = String(html`<div class="lines"><div class="table-wrap"><table class="tbl"><thead><tr>
      <th>المنتج</th>${o.showStock ? html`<th class="n">المتوفر</th>` : ''}${o.fields.map((f) => html`<th>${f.label}</th>`)}${o.lineTotal ? html`<th class="n">الإجمالي</th>` : ''}<th></th>
    </tr></thead><tbody></tbody></table></div>
    <div class="lines-add"><div class="field"><input class="pick" placeholder="ابحث عن منتج أو امسح الباركود ثم اضغط Enter…"></div></div></div>`);
  const tbody = $('tbody', el);
  const draw = (notify = true) => {
    tbody.innerHTML = String(lines.length ? html`${lines.map((l, i) => html`<tr>
      <td><b>${l.product.name}</b><br><small class="muted" dir="ltr">${l.product.sku}</small></td>
      ${o.showStock ? html`<td class="n"><span class="badge ${l.product.qty > 0 ? 'badge-green' : 'badge-red'}">${fmtNum(l.product.qty)}</span></td>` : ''}
      ${o.fields.map((f) => html`<td><input type="number" data-i="${i}" data-k="${f.key}" value="${l[f.key] ?? ''}" min="${f.min ?? 0}" step="${f.step ?? 'any'}" ${f.readonly ? 'readonly' : ''}></td>`)}
      ${o.lineTotal ? html`<td class="n" data-total="${i}">${fmtMoney(o.lineTotal(l))}</td>` : ''}
      <td><button type="button" class="icon-btn danger" data-rm="${i}" title="حذف السطر">${icon('trash')}</button></td></tr>`)}`
      : html`<tr><td colspan="9" class="muted" style="text-align:center;padding:18px">لم تتم إضافة أصناف بعد</td></tr>`);
    if (notify) o.onChange?.();
  };
  tbody.addEventListener('input', (e) => {
    const t = e.target.closest('[data-k]'); if (!t) return;
    const l = lines[Number(t.dataset.i)];
    l[t.dataset.k] = t.value === '' ? null : Number(t.value);
    if (o.lineTotal) { const c = $(`[data-total="${t.dataset.i}"]`, tbody); if (c) c.textContent = fmtMoney(o.lineTotal(l)); }
    o.onChange?.();
  });
  tbody.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { lines.splice(Number(b.dataset.rm), 1); draw(); } });
  const add = (p) => {
    const existing = lines.find((l) => l.product.id === p.id);
    const firstKey = o.fields[0].key;
    if (existing) {
      if (o.mergeIncrement !== false) existing[firstKey] = (existing[firstKey] || 0) + 1;
      draw(); toast(`تم تحديث كمية "${p.name}"`); return;
    }
    const l = { product: p };
    for (const f of o.fields) l[f.key] = f.default ? f.default(p) : null;
    lines.push(l); draw();
    setTimeout(() => { const inp = tbody.querySelector(`[data-i="${lines.length - 1}"][data-k="${firstKey}"]`); inp?.focus(); inp?.select(); }, 20);
  };
  productPicker($('.pick', el), { onPick: add, warehouseId: o.warehouseId || (() => null) });
  draw(false);
  return {
    add,
    lines,
    clear() { lines.length = 0; draw(); },
    redraw: () => draw(),
    items(map) { return lines.map(map); },
    focus() { $('.pick', el).focus(); },
  };
}
