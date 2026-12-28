// Help of /admin/: its own page (/admin/help/, which the menu opens) and, for whoever has not
// signed in yet, a button in the corner. The text comes written from the build (help.ts); here it
// is chosen by how one can enter and by what the person may do.
;(() => {
const script = document.currentScript
const data = JSON.parse(script.dataset.help)
const page = document.getElementById('help')
// Inside the CMS follow its interface language (same origin), like the other panels.
const embedded = (() => { try { return window.parent !== window && window.parent.location.origin === location.origin } catch { return false } })()
const outer = embedded ? window.parent.document.documentElement : null
const T = ((outer?.lang || navigator.language || 'en').toLowerCase().startsWith('es')) ? data.es : data.en

const user = () => { try { return JSON.parse(localStorage.getItem('sveltia-cms.user') || 'null') } catch { return null } }

function h (tag, props, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== undefined && value !== false && value !== null) node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false))
  return node
}

// Google and the code depend on the site's secrets, which can change without building it again.
let ways
const options = async () => ways ??= data.access ? await fetch('/api/access/options', { cache: 'no-store' }).then(response => response.json()).catch(() => ({})) : {}

async function linksOf (token) {
  if (!token) return { links: [] }
  try {
    const response = await fetch('/api/forms/admin/panel', { headers: { authorization: `GitHub ${token}` }, cache: 'no-store', credentials: 'omit' })
    return response.ok ? await response.json() : { links: [] }
  } catch {
    return { links: [] }
  }
}

const external = (href, text) => h('li', {}, h('a', { href, ...(href.startsWith('https:') ? { target: '_blank', rel: 'noopener noreferrer' } : {}) }, text))

function contact () {
  if (!data.contact) return null
  const value = decodeURIComponent(atob(data.contact))
  if (/^(https|tel):/.test(value)) return external(value, T.contact)
  return h('li', {}, `${T.contact}: `, h('a', { href: `mailto:${value}` }, value))
}

// `role` null: nobody has signed in and nobody knows what they will be able to do.
function blocks (open, role, links) {
  const shown = item => (!item.if || open[item.if]) && (!item.role || (role ? item.role === role : item.role === 'editor'))
  const more = [data.video ? external(data.video, T.video) : null, contact()].filter(Boolean)
  const asking = more.length ? h('section', {}, h('h2', {}, T.more), h('ul', {}, more)) : null
  const [entering, ...rest] = T.blocks.filter(shown).map(block => {
    const lines = block.lines.filter(shown)
    return lines.length ? h('section', {}, h('h2', {}, block.title), h('ul', {}, lines.map(line => h('li', {}, line.text)))) : null
  })
  // Whoever cannot get in needs someone to ask before anything else.
  return [
    ...(role ? [entering, ...rest, asking] : [entering, asking, ...rest]),
    links.length ? h('section', {}, h('h2', {}, T.links), h('ul', {}, links.map(link => external(link.url, link.label)))) : null
  ].filter(Boolean)
}

async function showPage () {
  const dark = window.matchMedia('(prefers-color-scheme: dark)')
  const theme = () => {
    let value = dark.matches ? 'dark' : 'light'
    if (outer) {
      const root = window.parent.document.querySelector('.sui.app-shell') || window.parent.document.body
      const lightness = Number(window.parent.getComputedStyle(root).getPropertyValue('--sui-background-color-1-hsl').trim().split(/\s+/)[2]?.replace('%', ''))
      if (['dark', 'light'].includes(outer.dataset.theme)) value = outer.dataset.theme
      else if (Number.isFinite(lightness)) value = lightness < 50 ? 'dark' : 'light'
    }
    document.documentElement.dataset.theme = value
  }
  theme()
  dark.addEventListener('change', theme)
  if (outer) {
    new MutationObserver(theme).observe(outer, { attributes: true, attributeFilter: ['data-theme'] })
    document.documentElement.dataset.embedded = 'true'
  }
  document.documentElement.lang = T === data.es ? 'es' : 'en'
  document.title = `${T.title} · ${document.title.split(' · ').slice(1).join(' · ')}`
  const draw = async () => {
    const person = user()
    const [open, { actor, links }] = await Promise.all([options(), linksOf(person?.token)])
    const role = actor ? (actor === 'forms' ? 'forms' : 'editor') : person?.soleaRole ?? (person?.token ? 'editor' : null)
    page.replaceChildren(
      ...(embedded ? [] : [h('a', { class: 'button help-back', href: role === 'forms' ? '/admin/forms/' : '/admin/' }, T.back), h('h1', {}, T.title)]),
      h('p', { class: 'muted' }, T.intro),
      ...blocks(open, role, links))
    page.setAttribute('aria-busy', 'false')
  }
  // Signed out in another tab: the links go.
  window.addEventListener('storage', event => { if (event.key === 'sveltia-cms.user' || event.key === null) draw() })
  await draw()
}

const STYLES = `
:host { all: initial; position: fixed; z-index: 1000; right: 16px; bottom: 16px; max-width: calc(100vw - 32px);
  --bg: #fff; --hover: #eaebec; --text: #0c0d0e; --line: #b2b7bc; --link: #1466b8; color-scheme: light;
  font: 15px/1.45 "Source Sans 3", system-ui, sans-serif; color: var(--text); }
@media (prefers-color-scheme: dark) { :host { --bg: #1e2226; --hover: #2e3338; --text: #f0f2f3; --line: #454c53; --link: #66b3ff; color-scheme: dark; } }
* { box-sizing: border-box; }
button { font: inherit; color: inherit; cursor: pointer; border: 1px solid var(--line); background: var(--bg); }
button:hover { background: var(--hover); }
:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.open { display: flex; align-items: center; gap: 8px; margin-left: auto; min-height: 44px; padding: 8px 18px; border-radius: 22px; font-weight: 600; box-shadow: 0 2px 10px rgb(0 0 0 / .14); }
.open svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
.card { display: flex; flex-direction: column; width: 400px; max-width: 100%; max-height: min(75vh, 600px); border: 1px solid var(--line); border-radius: 10px; background: var(--bg); box-shadow: 0 6px 24px rgb(0 0 0 / .22); }
/* The sign-in page of the CMS has a line of its own at the bottom. */
@media (max-width: 767px) { :host([data-cms]) { bottom: 56px; } }
header { display: flex; align-items: center; gap: 8px; padding: 8px 8px 0 20px; }
header h1 { flex: 1; margin: 0; font-size: 18px; line-height: 1.3; }
header button { width: 44px; height: 44px; border: 0; border-radius: 50%; font-size: 24px; line-height: 1; }
.body { padding: 0 20px 20px; overflow: auto; overscroll-behavior: contain; }
h2 { margin: 14px 0 4px; font-size: 15px; }
ul { margin: 0; padding-left: 18px; }
li { margin: 4px 0; overflow-wrap: anywhere; }
a { color: var(--link); }
`

function bubble () {
  let host, root
  let open = false
  const draw = async focus => {
    const content = open ? blocks(await options(), null, []) : []
    if (!host) return
    const toggle = () => { open = !open; draw(true) }
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    circle.setAttribute('viewBox', '0 0 24 24')
    circle.setAttribute('aria-hidden', 'true')
    for (const d of ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8', 'M12 17v.01']) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', d)
      circle.append(path)
    }
    root.replaceChildren(open
      ? h('section', { class: 'card', role: 'dialog', 'aria-label': T.title }, h('header', {}, h('h1', {}, T.title), h('button', { type: 'button', 'aria-label': T.close, onclick: toggle }, '×')), h('div', { class: 'body', tabindex: '0' }, content))
      : h('button', { type: 'button', class: 'open', 'aria-expanded': 'false', onclick: toggle }, circle, T.title))
    if (focus) root.querySelector('button').focus()
  }
  // Signing in with GitHub happens in this same page and gives no event.
  const update = () => {
    const signedIn = Boolean(user()?.token)
    if (signedIn) { host?.remove(); host = null; open = false; return }
    if (host) return
    host = document.createElement('solea-help')
    host.toggleAttribute('data-cms', !document.querySelector('main'))
    root = host.attachShadow({ mode: 'open' })
    // Not a <style>: the policy of the sign-in page only lets files in.
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(STYLES)
    root.adoptedStyleSheets = [sheet]
    root.addEventListener('keydown', event => { if (event.key === 'Escape' && open) { open = false; draw(true) } })
    document.body.append(host)
    draw()
  }
  update()
  setInterval(update, 1000)
}

if (page) showPage()
else bubble()
})()
