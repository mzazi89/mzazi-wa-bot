/** Shared rendering helpers. Same markup and classes the existing pages use. */

export const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export const fmtDate = (ts) =>
  ts ? new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'

export const fmtDay = (ts) => (ts ? new Date(ts).toLocaleDateString() : '—')

export function relTime(ts) {
  if (!ts) return '—'
  const diff = Math.round((Date.now() - ts) / 1000)
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`
  return `${Math.round(diff / 86400)}d ago`
}

const STATUS_LABEL = {
  open: 'connected', pairing: 'awaiting code', connecting: 'connecting',
  reconnecting: 'reconnecting', logged_out: 'unlinked', error: 'error', idle: 'idle',
}

export const statusPill = (status) => `<span class="pill ${status}">${STATUS_LABEL[status] || status}</span>`

export const badge = (text, tone = 'info') => `<span class="pill ${tone === 'ok' ? 'open' : tone}">${esc(text)}</span>`

export const stat = (label, value, detail = '') => `
  <div class="panel stat">
    <div class="k">${esc(label)}</div>
    <div class="v">${esc(value)}</div>
    ${detail ? `<div class="d">${esc(detail)}</div>` : ''}
  </div>`

export const loading = (rows = 3) =>
  `<div class="panel pad">${Array.from({ length: rows }, () => '<div class="skeleton"></div>').join('')}</div>`

export const empty = (text, action = '') =>
  `<div class="panel empty-state">${esc(text)}${action ? `<div style="margin-top:12px">${action}</div>` : ''}</div>`

export const errorState = (message, retryLabel = 'Try again') =>
  `<div class="panel pad">
     <div class="notice warning" style="margin-bottom:12px">${esc(message)}</div>
     <button class="small" data-retry>${esc(retryLabel)}</button>
   </div>`

export const notice = (text, tone = 'info') => `<div class="notice ${tone}">${esc(text)}</div>`

export function table(headers, rows, { emptyText = 'Nothing here yet.' } = {}) {
  if (!rows.length) return empty(emptyText)
  return `
    <div class="panel table-wrap">
      <table class="data">
        <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`
}

export const sectionHead = (title, hint = '', action = '') => `
  <div class="section-head">
    <h2>${esc(title)}</h2>
    ${hint ? `<p>${esc(hint)}</p>` : ''}
    ${action ? `<div class="spacer"></div>${action}` : ''}
  </div>`

export const noticeTile = (a) => `
  <div class="list-item">
    <div style="flex:1">
      <b style="font-size:13.5px">${esc(a.title)}</b>
      <div style="color:var(--muted);font-size:13px;margin-top:2px">${esc(a.body)}</div>
    </div>
    <div class="time">${relTime(a.createdAt)}</div>
  </div>`

export const planTone = (id) => ({ free: 'info', starter: 'ok', pro: 'warning' }[id] || 'info')
