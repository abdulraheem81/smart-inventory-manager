import { html, fmtNum, fmtMoney } from './ui.js';

export const cell = (c, v) => {
  if (c.type === 'money') return fmtMoney(v);
  if (c.type === 'number') return fmtNum(v);
  return v ?? '—';
};
export function reportTable(rep) {
  if (!rep.rows.length) return html`<div class="empty">لا توجد بيانات لهذا التقرير ضمن المعايير المحددة</div>`;
  const num = (c) => c.type === 'money' || c.type === 'number';
  return html`<div class="table-wrap"><table class="tbl report-tbl">
    <thead><tr>${rep.columns.map((c) => html`<th class="${num(c) ? 'n' : ''}">${c.label}</th>`)}</tr></thead>
    <tbody>${rep.rows.map((r) => html`<tr>${rep.columns.map((c) => html`<td class="${num(c) ? 'n' : ''}">${cell(c, r[c.key])}</td>`)}</tr>`)}</tbody>
    ${rep.totals ? html`<tfoot><tr>${rep.columns.map((c) => html`<td class="${num(c) ? 'n' : ''}">${rep.totals[c.key] !== undefined ? cell(c, rep.totals[c.key]) : ''}</td>`)}</tr></tfoot>` : ''}
  </table></div>`;
}
