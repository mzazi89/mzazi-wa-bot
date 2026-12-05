import { esc, relTime, loading, errorState } from './ui.js'
import * as userViews from './views-user.js'
import * as adminViews from './views-admin.js'
import * as publicViews from './views-public.js'

const $ = (id) => document.getElementById(id)

export const state = {
  user: null,
  me: null,
  allowSignup: true,
  resetToken: new URLSearchParams(location.search).get('reset') || '',
}

// ── http ────────────────────────────────────────────────────────────────────
export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) }
  if (options.body) headers['content-type'] = 'application/json'
  const res = await fetch(path, { ...options, headers, credentials: 'same-origin' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`)
    err.status = res.status
    if (res.status === 401 && state.user) signedOut()
    throw err
  }
  return data
}

function toast(message) {
  const el = $('toast')
  el.textContent = message
  el.classList.add('show')
  clearTimeout(el._t)
  el._t = setTimeout(() => el.classList.remove('show'), 3400)
}

function authMessage(text, kind = 'err') {
  const el = $('authMsg')
  el.className = `msg ${kind} show`
  el.textContent = text
}
const clearAuthMessage = () => { $('authMsg').className = 'msg' }

// ── routes ──────────────────────────────────────────────────────────────────
const routes = [
  { path: /^\/dashboard$/, title: 'Dashboard overview', group: 'user', view: userViews.dashboard, nav: 'dashboard' },
  { path: /^\/bots$/, title: 'My bots', group: 'user', view: userViews.bots, nav: 'bots' },
  { path: /^\/pair$/, title: 'Pair a new bot', group: 'user', view: userViews.pair, nav: 'pair' },
  { path: /^\/bots\/([^/]+)\/console$/, title: 'Bot console', group: 'user', view: userViews.botConsole, nav: 'bots' },
  { path: /^\/bots\/([^/]+)\/settings$/, title: 'Bot settings', group: 'user', view: userViews.botSettings, nav: 'bots' },
  { path: /^\/bots\/([^/]+)$/, title: 'Bot detail', group: 'user', view: userViews.botDetail, nav: 'bots' },
  { path: /^\/commands$/, title: 'Commands', group: 'user', view: userViews.commands, nav: 'commands' },
  { path: /^\/plans$/, title: 'Subscription & plans', group: 'user', view: userViews.plans, nav: 'plans' },
  { path: /^\/profile$/, title: 'Profile', group: 'user', view: userViews.profile, nav: 'profile' },
  { path: /^\/security$/, title: 'Account security', group: 'user', view: userViews.security, nav: 'security' },

  { path: /^\/admin$/, title: 'Admin overview', group: 'admin', view: adminViews.overview, nav: 'admin' },
  { path: /^\/admin\/users$/, title: 'Users management', group: 'admin', view: adminViews.users, nav: 'admin-users' },
  { path: /^\/admin\/sessions$/, title: 'Bot sessions', group: 'admin', view: adminViews.sessions, nav: 'admin-sessions' },
  { path: /^\/admin\/pairing-logs$/, title: 'Pairing logs', group: 'admin', view: adminViews.pairingLogs, nav: 'admin-pairing' },
  { path: /^\/admin\/payments$/, title: 'Plans & payments', group: 'admin', view: adminViews.payments, nav: 'admin-payments' },
  { path: /^\/admin\/announcements$/, title: 'Announcements', group: 'admin', view: adminViews.announcements, nav: 'admin-announcements' },
  { path: /^\/admin\/settings$/, title: 'System settings', group: 'admin', view: adminViews.settings, nav: 'admin-settings' },
  { path: /^\/admin\/logs$/, title: 'System logs', group: 'admin', view: adminViews.logs, nav: 'admin-logs' },

  { path: /^\/features$/, title: 'Features', group: 'public', view: publicViews.features, nav: 'features' },
  { path: /^\/docs$/, title: 'Documentation', group: 'public', view: publicViews.docs, nav: 'docs' },
  { path: /^\/faq$/, title: 'FAQ', group: 'public', view: publicViews.faq, nav: 'faq' },
  { path: /^\/support$/, title: 'Contact & support', group: 'public', view: publicViews.support, nav: 'support' },
  { path: /^\/privacy$/, title: 'Privacy policy', group: 'public', view: publicViews.privacy, nav: 'privacy' },
  { path: /^\/terms$/, title: 'Terms of service', group: 'public', view: publicViews.terms, nav: 'terms' },
]

const currentPath = () => {
  const raw = location.hash.replace(/^#/, '')
  return raw.startsWith('/') ? raw.split('?')[0] : '/dashboard'
}

function resolve(path) {
  for (const route of routes) {
    const match = path.match(route.path)
    if (match) return { route, params: match.slice(1) }
  }
  return null
}

const isPublic = (route) => route.group === 'public'

// ── navigation ──────────────────────────────────────────────────────────────
export function go(path) {
  if (location.hash === `#${path}`) renderRoute()
  else location.hash = path
}

export function refresh() {
  renderRoute()
}

const navItem = (path, label, icon, key, count) => `
  <a class="nav-item ${activeNav === key ? 'active' : ''}" href="#${path}" data-nav="${key}">
    <span class="ico">${icon}</span><span>${esc(label)}</span>
    ${count !== undefined && count !== '' ? `<span class="count">${esc(count)}</span>` : ''}
  </a>`

let activeNav = 'dashboard'

function shell(route, body) {
  const bots = state.me?.limits?.bots ?? 0
  const isAdmin = state.user?.role === 'admin'
  return `
  <div class="shell">
    <div class="mobile-bar">
      <button class="burger" id="burger" aria-label="Open menu" aria-expanded="false" aria-controls="sidebar">
        <i></i><i></i><i></i>
      </button>
      <div class="brand">
        <div class="logo">M</div>
        <div><b>${esc(route.title)}</b></div>
      </div>
      <span class="userchip who"><span class="avatar">${esc((state.user?.username || '?').slice(0, 1).toUpperCase())}</span>${esc(state.user?.username || '')}</span>
    </div>
    <div class="scrim" id="scrim"></div>
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="logo">M</div>
        <div><b>Mzazi Bot</b><span>WhatsApp pairing</span></div>
      </div>
      <div class="nav">
        <div class="nav-label">User dashboard</div>
        ${navItem('/dashboard', 'Overview', '◱', 'dashboard')}
        ${navItem('/bots', 'My bots', '◎', 'bots', bots)}
        ${navItem('/pair', 'Pair new bot', '＋', 'pair')}
        ${navItem('/commands', 'Commands', '⌘', 'commands')}
        ${navItem('/plans', 'Plans & billing', '◈', 'plans')}
        ${navItem('/profile', 'Profile', '☺', 'profile')}
        ${navItem('/security', 'Account security', '⚿', 'security')}
        ${isAdmin ? `
          <div class="nav-label">Admin panel</div>
          ${navItem('/admin', 'Overview', '▤', 'admin')}
          ${navItem('/admin/users', 'Users', '⚇', 'admin-users')}
          ${navItem('/admin/sessions', 'Bot sessions', '◎', 'admin-sessions')}
          ${navItem('/admin/pairing-logs', 'Pairing logs', '⌁', 'admin-pairing')}
          ${navItem('/admin/payments', 'Plans & payments', '◈', 'admin-payments')}
          ${navItem('/admin/announcements', 'Announcements', '✉', 'admin-announcements')}
          ${navItem('/admin/settings', 'System settings', '⚙', 'admin-settings')}
          ${navItem('/admin/logs', 'System logs', '≡', 'admin-logs')}
        ` : ''}
        <div class="nav-label">Resources</div>
        ${navItem('/features', 'Features', '✦', 'features')}
        ${navItem('/docs', 'Documentation', '▭', 'docs')}
        ${navItem('/faq', 'FAQ', '?', 'faq')}
        ${navItem('/support', 'Contact & support', '✆', 'support')}
        ${navItem('/privacy', 'Privacy policy', '⛉', 'privacy')}
        ${navItem('/terms', 'Terms of service', '§', 'terms')}
      </div>
      <div class="shell-foot">
        Signed in as <b>${esc(state.user?.username || '')}</b><br />${esc(state.user?.role || 'user')} · ${esc(state.me?.plan?.name || 'Free')} plan
        <button class="small" id="signOutDrawer" style="width:100%;margin-top:10px">Sign out</button>
      </div>
    </aside>
    <main class="main">
      <div class="topbar">
        <div>
          <h1>${esc(route.title)}</h1>
          <div class="crumbs">Mzazi Bot · ${esc(route.group === 'admin' ? 'Admin panel' : 'User dashboard')}</div>
        </div>
        <div class="spacer"></div>
        <span class="userchip"><span class="avatar">${esc((state.user?.username || '?').slice(0, 1).toUpperCase())}</span>${esc(state.user?.username || '')}</span>
        <button class="ghost small" id="signOutBtn">Sign out</button>
      </div>
      <div id="pageBody">${body}</div>
    </main>
  </div>`
}

let onLeaveCleanup = null

async function renderRoute() {
  // Views that poll (console, logs) register a cleanup so timers never leak.
  onLeaveCleanup?.()
  onLeaveCleanup = null

  const path = currentPath()
  const found = resolve(path)

  if (!found) {
    if (!state.user) return showAuth()
    document.getElementById('app').innerHTML = shell({ title: 'Not found', group: 'user' },
      `<div class="panel pad"><h2>Page not found</h2><p class="hint">There is nothing at <code class="inline">#${esc(path)}</code>.</p>
       <a class="nav-item" style="display:inline-flex" href="#/dashboard">Back to the dashboard</a></div>`)
    bindShell()
    return
  }

  const { route, params } = found

  if (!state.user && !isPublic(route)) return showAuth()

  activeNav = route.nav
  $('viewAuth').classList.add('hidden')
  const app = $('app')
  app.classList.remove('hidden')

  if (state.user) state.me = await api('/api/me').catch(() => state.me)

  const ctx = {
    params,
    api,
    go,
    refresh,
    toast,
    onLeave: (fn) => { onLeaveCleanup = fn },
    user: state.user,
    me: state.me,
    state,
  }

  // public pages work signed in (inside the shell) and signed out (standalone)
  if (isPublic(route) && !state.user) {
    app.innerHTML = `
      <div class="wrap" style="max-width:900px">
        <header>
          <div class="logo">M</div>
          <div><h1>Mzazi Bot</h1><p class="sub">WhatsApp bot pairing platform</p></div>
          <div class="spacer"></div>
          <a class="nav-item" href="#/features">Features</a>
          <a class="nav-item" href="#/docs">Docs</a>
          <a class="nav-item" href="#/faq">FAQ</a>
          <a class="nav-item" href="#/support">Support</a>
          <button class="primary small" id="publicSignIn" style="width:auto">Sign in</button>
        </header>
        <div id="pageBody"></div>
      </div>`
    $('publicSignIn').onclick = () => showAuth()
    await mountInto($('pageBody'), route, ctx)
    return
  }

  app.innerHTML = shell(route, loading())
  bindShell()
  await mountInto($('pageBody'), route, ctx)
}

async function mountInto(container, route, ctx) {
  try {
    const result = await route.view(ctx)
    if (result === null) return // view navigated away
    container.innerHTML = result.html
    result.bind?.(container, ctx)
  } catch (err) {
    container.innerHTML = errorState(err.message)
    container.querySelector('[data-retry]')?.addEventListener('click', () => renderRoute())
  }
}

let drawer = null
let drawerGlobalsBound = false

/**
 * Off-canvas navigation on phones. The sidebar is re-rendered on every route
 * change, so element listeners are re-bound each time while the document-level
 * ones (Escape, viewport change) are bound once and read the current refs.
 */
function bindDrawer() {
  drawer = { sidebar: $('sidebar'), scrim: $('scrim'), burger: $('burger') }
  const { sidebar, scrim, burger } = drawer
  if (!sidebar || !burger || !scrim) return

  const setOpen = (open) => {
    sidebar.classList.toggle('open', open)
    scrim.classList.toggle('show', open)
    burger.classList.toggle('x', open)
    burger.setAttribute('aria-expanded', String(open))
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu')
    document.body.style.overflow = open ? 'hidden' : ''
  }

  drawer.setOpen = setOpen

  burger.addEventListener('click', () => setOpen(!sidebar.classList.contains('open')))
  scrim.addEventListener('click', () => setOpen(false))
  // Any navigation inside the drawer closes it, so the page is visible straight away.
  sidebar.addEventListener('click', (e) => {
    if (e.target.closest('.nav-item, [data-nav]')) setOpen(false)
  })

  if (drawerGlobalsBound) return
  drawerGlobalsBound = true

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer?.sidebar?.classList.contains('open')) drawer.setOpen(false)
  })
  // Returning to a desktop width must not leave the drawer state behind.
  window.matchMedia('(min-width: 901px)').addEventListener('change', (e) => {
    if (e.matches && drawer?.sidebar?.classList.contains('open')) drawer.setOpen(false)
  })
}

function bindShell() {
  bindDrawer()
  const signOut = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
    signedOut()
  }
  $('signOutBtn')?.addEventListener('click', signOut)
  $('signOutDrawer')?.addEventListener('click', signOut)
}

// ── auth screens (the original single-page flow, unchanged behaviour) ───────
function showPane(name) {
  clearAuthMessage()
  for (const id of ['paneLogin', 'paneSignup', 'paneForgot', 'paneReset']) {
    $(id).classList.toggle('hidden', id !== `pane${name}`)
  }
  const focus = { Login: 'loginUser', Signup: 'suUser', Forgot: 'fgUser', Reset: 'rsPass' }[name]
  setTimeout(() => $(focus)?.focus(), 40)
}

function showAuth(pane) {
  $('app').classList.add('hidden')
  $('viewAuth').classList.remove('hidden')
  showPane(pane || (state.resetToken ? 'Reset' : 'Login'))
  if (state.resetToken) showPane('Reset')
}

function signedOut() {
  state.user = null
  state.me = null
  showAuth('Login')
}

async function afterLogin(user) {
  state.user = user
  state.me = await api('/api/me').catch(() => null)
  const start = state.user.role === 'admin' && (!location.hash || location.hash === '#/dashboard') ? '/dashboard' : currentPath()
  if (!location.hash || location.hash === '#') location.hash = start
  await renderRoute()
}

function bindAuthForms() {
  document.addEventListener('click', (e) => {
    const reveal = e.target.closest('[data-reveal]')
    if (!reveal) return
    const input = $(reveal.dataset.reveal)
    const showing = input.type === 'text'
    input.type = showing ? 'password' : 'text'
    reveal.textContent = showing ? 'Show' : 'Hide'
  })

  $('toSignup').onclick = () => showPane('Signup')
  $('toLoginFromSignup').onclick = () => showPane('Login')
  $('toForgot').onclick = () => showPane('Forgot')
  $('toLoginFromForgot').onclick = () => showPane('Login')
  $('toLoginFromReset').onclick = () => {
    state.resetToken = ''
    history.replaceState({}, '', '/')
    showPane('Login')
  }

  $('formLogin').onsubmit = async (e) => {
    e.preventDefault()
    clearAuthMessage()
    const btn = $('loginBtn'); btn.disabled = true; btn.textContent = 'Signing in…'
    try {
      const { user } = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('loginUser').value.trim(), password: $('loginPass').value }),
      })
      $('loginPass').value = ''
      await afterLogin(user)
    } catch (err) { authMessage(err.message) }
    finally { btn.disabled = false; btn.textContent = 'Sign in' }
  }

  $('formSignup').onsubmit = async (e) => {
    e.preventDefault()
    clearAuthMessage()
    if ($('suPass').value !== $('suPass2').value) return authMessage('The two passwords do not match.')
    const btn = $('signupBtn'); btn.disabled = true; btn.textContent = 'Creating…'
    try {
      const { user } = await api('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          username: $('suUser').value.trim(),
          password: $('suPass').value,
          email: $('suEmail').value.trim(),
        }),
      })
      $('suPass').value = $('suPass2').value = ''
      toast('Account created')
      await afterLogin(user)
    } catch (err) { authMessage(err.message) }
    finally { btn.disabled = false; btn.textContent = 'Create account' }
  }

  $('formForgot').onsubmit = async (e) => {
    e.preventDefault()
    clearAuthMessage()
    const btn = $('forgotBtn'); btn.disabled = true; btn.textContent = 'Sending…'
    try {
      const { delivery } = await api('/api/auth/forgot', {
        method: 'POST', body: JSON.stringify({ username: $('fgUser').value.trim() }),
      })
      authMessage(
        delivery === 'email'
          ? 'If that account exists, a reset link is on its way. Check the inbox, including spam.'
          : 'Email delivery is not configured on this server. The reset link was written to the server log — the owner can also fetch it with ADMIN_TOKEN.',
        delivery === 'email' ? 'ok' : 'info'
      )
    } catch (err) { authMessage(err.message) }
    finally { btn.disabled = false; btn.textContent = 'Send reset link' }
  }

  $('formReset').onsubmit = async (e) => {
    e.preventDefault()
    clearAuthMessage()
    if ($('rsPass').value !== $('rsPass2').value) return authMessage('The two passwords do not match.')
    const btn = $('resetBtn'); btn.disabled = true; btn.textContent = 'Saving…'
    try {
      await api('/api/auth/reset', {
        method: 'POST',
        body: JSON.stringify({ token: state.resetToken, password: $('rsPass').value }),
      })
      state.resetToken = ''
      history.replaceState({}, '', '/')
      authMessage('Password updated. Sign in with the new password.', 'ok')
      showPane('Login')
    } catch (err) { authMessage(err.message) }
    finally { btn.disabled = false; btn.textContent = 'Set password' }
  }
}

// ── boot ────────────────────────────────────────────────────────────────────
;(async function boot() {
  bindAuthForms()
  window.addEventListener('hashchange', renderRoute)

  try {
    const me = await api('/api/auth/me')
    state.allowSignup = me.allowSignup
    $('toSignup').classList.toggle('hidden', !me.allowSignup)

    if (!me.user) {
      const path = currentPath()
      const route = resolve(path)?.route
      if (route && isPublic(route) && location.hash) return renderRoute()
      return showAuth(state.resetToken ? 'Reset' : 'Login')
    }

    state.user = me.user
    state.me = await api('/api/me').catch(() => null)
    if (!location.hash) location.hash = '/dashboard'
    await renderRoute()
  } catch {
    showAuth(state.resetToken ? 'Reset' : 'Login')
  }
})()
