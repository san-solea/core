// /admin/ of a site without content to edit: the menu of its panels, each in its own page as in the
// CMS, and the same session (`sveltia-cms.user`), so nothing changes for them if one day there is a CMS.
;(() => {
const main = document.getElementById('panels')
const { site, access, github, icon, logo, plate } = main.dataset
const pages = main.dataset.pages.split(' ')
const ES = {
  orders: 'Pedidos', forms: 'Formularios', mail: 'Correo', help: 'Ayuda', menu: 'Panel', visit: 'Ver la web', signout: 'Cerrar sesión',
  title: 'Entrar en el panel', github: 'Entrar con GitHub', none: 'Todavía no se puede entrar en este panel. Avisa a quien gestiona la web.',
  denied: 'Esa cuenta de GitHub no tiene permiso de escritura en el repositorio de esta web.', failed: 'No se ha podido entrar con GitHub. Vuelve a intentarlo.', blocked: 'El navegador ha bloqueado la ventana de GitHub. Permite las ventanas emergentes de esta web y vuelve a intentarlo.', back: 'Entrar de otra forma'
}
const EN = {
  orders: 'Orders', forms: 'Forms', mail: 'Mail', help: 'Help', menu: 'Panel', visit: 'Visit the site', signout: 'Sign out',
  title: 'Sign in to the panel', github: 'Sign in with GitHub', none: 'Nobody can sign in to this panel yet. Tell whoever manages the site.',
  denied: 'That GitHub account has no write access to this site’s repository.', failed: 'Could not sign in with GitHub. Please try again.', blocked: 'The browser blocked the GitHub window. Allow pop-ups for this site and try again.', back: 'Sign in another way'
}
const spanish = (navigator.language || 'en').toLowerCase().startsWith('es')
const T = spanish ? ES : EN
const ICONS = { orders: 'shopping_bag', forms: 'inbox', mail: 'mail', help: 'help' }
const KEY = 'sveltia-cms.user'
const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null } }
const drop = () => { try { localStorage.removeItem(KEY) } catch {} }

function h (tag, props, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== undefined && value !== false && value !== null) node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false))
  return node
}
const symbol = name => h('span', { class: 'ms', 'aria-hidden': 'true' }, name)

let token = ''

function signIn (error = '') {
  token = ''
  // With other ways in, those come first; `?github` is the link of that page.
  if (access && !error && !new URLSearchParams(location.search).has('github')) {
    try { if (location.hash.length > 1) sessionStorage.setItem('solea.next', location.hash) } catch {}
    return location.replace('/admin/login/')
  }
  main.className = 'login'
  main.replaceChildren(h('div', { class: 'login-card' },
    logo ? h('img', { class: 'login-logo', src: logo, alt: '', 'data-plate': plate }) : null,
    h('h1', {}, T.title), h('p', { class: 'muted' }, site),
    error ? h('p', { class: 'alert alert-error', role: 'alert' }, error) : null,
    github ? h('button', { type: 'button', class: 'button primary', onclick: withGitHub }, T.github) : h('p', {}, T.none),
    access ? h('a', { class: 'login-github', href: '/admin/login/' }, T.back) : null))
}

// The same exchange as the CMS with its authenticator: the window greets, it is answered, and only
// then it gives the token, to this origin.
function withGitHub () {
  const address = new URL(github)
  address.searchParams.set('provider', 'github')
  address.searchParams.set('site_id', location.hostname)
  const popup = window.open(address, 'auth', `width=600,height=800,left=${Math.max(0, screen.availWidth / 2 - 300)},top=${Math.max(0, screen.availHeight / 2 - 400)}`)
  if (!popup) return signIn(T.blocked)
  const { origin } = address
  const listen = event => {
    if (event.source !== popup || event.origin !== origin || typeof event.data !== 'string') return
    if (event.data === 'authorizing:github') return popup.postMessage(event.data, origin)
    const [, result, text] = /^authorization:github:(success|error):(.+)$/s.exec(event.data) ?? []
    if (!result) return
    end()
    popup.close()
    let given
    try { given = JSON.parse(text).token } catch {}
    if (result !== 'success' || typeof given !== 'string') return signIn(T.failed)
    localStorage.setItem(KEY, JSON.stringify({ backendName: 'github', token: given }))
    history.replaceState(null, '', '/admin/')
    start()
  }
  const watch = setInterval(() => { if (popup.closed) end() }, 1000)
  const end = () => { clearInterval(watch); window.removeEventListener('message', listen) }
  window.addEventListener('message', listen)
}

function signOut () {
  const ended = token
  drop()
  if (ended.startsWith('solea_')) fetch('/api/access/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ended }), keepalive: true }).catch(() => {})
  signIn()
}

const current = () => pages.find(page => location.hash === `#/${page}`) ?? pages[0]

function open () {
  const page = current()
  for (const link of main.querySelectorAll('[data-page]')) {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  document.title = `${T[page]} · ${site}`
  const frame = main.querySelector('iframe')
  if (frame?.dataset.page === page) return
  // A new one: changing the address of the old one would add a step to the browser's history.
  const next = h('iframe', { src: `/admin/${page}/`, title: T[page], 'data-page': page })
  if (frame) frame.replaceWith(next)
  else main.append(next)
}

function menu () {
  const item = page => h('a', { href: `#/${page}`, class: `tab${page === 'help' ? ' icon-only' : ''}`, 'data-page': page, title: page === 'help' ? T.help : undefined }, symbol(ICONS[page]), h('span', { class: page === 'help' ? 'sr-only' : undefined }, T[page]))
  main.className = 'panels'
  main.replaceChildren(h('header', { class: 'toolbar panels-toolbar' },
    h('a', { class: 'panels-site', href: '/', target: '_blank', rel: 'noopener', title: T.visit, 'aria-label': `${T.visit}: ${site}` }, icon ? h('img', { src: icon, alt: '' }) : null, h('span', { class: icon ? 'panels-name' : undefined }, site)),
    h('nav', { class: 'tabs', 'aria-label': T.menu }, pages.map(item)),
    h('button', { type: 'button', class: 'button icon-button', title: T.signout, 'aria-label': T.signout, onclick: signOut }, symbol('logout'))))
  open()
}

async function start () {
  const user = read()
  if (!user?.token) return signIn()
  token = user.token
  let actor = ''
  try {
    const response = await fetch('/api/forms/admin/panel', { headers: { authorization: `GitHub ${token}` }, cache: 'no-store', credentials: 'omit' })
    if (response.status === 401) {
      // Another tab may have signed in while this was being asked: that session is not the one refused.
      if (read()?.token !== user.token) return start()
      drop()
      return signIn(token.startsWith('solea_') ? '' : T.denied)
    }
    actor = (await response.json()).actor
  } catch {}
  // If it could not be asked, each panel says what is wrong with it.
  if (actor === 'forms') {
    localStorage.setItem(KEY, JSON.stringify({ ...user, soleaRole: 'forms' }))
    return location.replace('/admin/forms/')
  }
  if (user.soleaRole) {
    const { soleaRole, ...rest } = user
    localStorage.setItem(KEY, JSON.stringify(rest))
  }
  menu()
}

const dark = window.matchMedia('(prefers-color-scheme: dark)')
const theme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light' }
theme()
dark.addEventListener('change', theme)
document.documentElement.lang = spanish ? 'es' : 'en'
window.addEventListener('hashchange', () => { if (token) open() })
// A panel ends the session by removing it, and so does another tab.
window.addEventListener('storage', () => {
  const now = read()?.token ?? ''
  if (token && !now) signIn()
  else if (now !== token) start()
})
start()
})()
