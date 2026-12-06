import { api, setCsrf } from './api.js';
import { html, state, fmtDateTime } from './ui.js';
import { reportTable } from './report-render.js';

async function main() {
  const doc = document.getElementById('doc');
  const q = new URLSearchParams(location.search);
  const name = q.get('report'); q.delete('report');
  try {
    const me = await api.get('/api/auth/me');
    setCsrf(me.csrf); state.currency = me.settings?.currency || state.currency;
    const rep = await api.get('/api/reports/' + encodeURIComponent(name) + '?' + q.toString());
    document.title = `${rep.title} — ${rep.company}`;
    doc.innerHTML = String(html`<header class="doc-head">
        <div><div class="company">${rep.company}</div><h1>${rep.title}</h1>${rep.subtitle ? html`<div class="muted small">${rep.subtitle}</div>` : ''}</div>
        <div class="doc-meta">تاريخ الإنشاء: ${fmtDateTime(rep.generated_at)}<br>أعده: ${me.user.full_name}<br>عدد السجلات: ${rep.rows.length}</div>
      </header>
      ${reportTable(rep)}
      <footer class="doc-foot"><span>Smart Inventory Manager</span><span>${fmtDateTime(rep.generated_at)}</span></footer>`);
    setTimeout(() => window.print(), 400);
  } catch (e) {
    doc.innerHTML = String(html`<div class="empty"><p>${e.status === 401 ? 'يجب تسجيل الدخول أولاً' : e.message}</p></div>`);
  }
}
document.getElementById('do-print').addEventListener('click', () => window.print());
main();
