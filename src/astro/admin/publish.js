// Why a change saved in the CMS was not published, and what to improve in what was. Sveltia shows
// in its toolbar whether the site is being built, updated or failed; this only appears when there
// is something to explain, and never repeats that state.
// Same session as the panels: the GitHub token the CMS keeps in localStorage (same origin).

// Wrapped: a global of this script would hide the browser's or Sveltia's own.
;(() => {
const ES = {
  failed: 'Tu cambio no se ha publicado', failedChip: 'Sin publicar: ver qué corregir',
  failedIntro: 'Lo que has escrito está guardado y la web sigue como estaba. Corrige esto:',
  again: 'Después pulsa «Guardar y publicar». Volver a guardar sin corregirlo no sirve.',
  system: 'La web no se ha podido actualizar', systemChip: 'Sin publicar: no es por tu cambio',
  systemIntro: 'No es por tu cambio: lo que has escrito está guardado y no hace falta que lo repitas.',
  notified: to => `Hemos avisado a ${to}.`, tell: to => `Avisa a ${to}.`,
  mirror: 'La web se ha publicado, pero su copia en Netlify aún muestra la versión anterior. No es por tu cambio.',
  mirrorTitle: 'Publicado, con un retraso', mirrorChip: 'Publicado, con un retraso',
  warnings: 'Publicado. Se puede mejorar', warningsChip: n => `${n} ${n === 1 ? 'aviso' : 'avisos'} en la web`,
  warningsIntro: 'Tu cambio ya está en la web. Esto no impide publicar, pero conviene corregirlo:',
  others: n => `En otras entradas (${n})`, open: 'Abrir', field: 'campo', page: 'Página', close: 'Cerrar', minimize: 'Minimizar', region: 'Resultado de la publicación'
}
const EN = {
  failed: 'Your change was not published', failedChip: 'Not published: see what to fix',
  failedIntro: 'What you wrote is saved and the site is as it was. Fix this:',
  again: 'Then press “Save and Publish”. Saving again without fixing it will not help.',
  system: 'The site could not be updated', systemChip: 'Not published: not because of your change',
  systemIntro: 'It is not because of your change: what you wrote is saved and you do not need to do it again.',
  notified: to => `We have told ${to}.`, tell: to => `Please tell ${to}.`,
  mirror: 'The site was published, but its copy in Netlify still shows the previous version. It is not because of your change.',
  mirrorTitle: 'Published, with a delay', mirrorChip: 'Published, with a delay',
  warnings: 'Published. It can be better', warningsChip: n => `${n} ${n === 1 ? 'notice' : 'notices'} on the site`,
  warningsIntro: 'Your change is on the site. This does not stop it, but it is worth fixing:',
  others: n => `In other entries (${n})`, open: 'Open', field: 'field', page: 'Page', close: 'Close', minimize: 'Minimize', region: 'Publication result'
}
const T = (navigator.language || 'en').toLowerCase().startsWith('es') ? ES : EN

// Its own colours: the names of Sveltia's change between versions; only its theme is followed.
const STYLES = `
:host { all: initial; position: fixed; z-index: 1000; right: 16px; bottom: 16px; max-width: calc(100vw - 32px);
  --bg: #fff; --hover: #eaebec; --text: #0c0d0e; --line: #b2b7bc; --soft: #c9cccf; --link: #1466b8; color-scheme: light;
  font: 15px/1.45 "Source Sans 3", system-ui, sans-serif; color: var(--text); }
:host([data-theme="dark"]) { --bg: #121416; --hover: #25292d; --text: #f0f2f3; --line: #373d43; --soft: #2e3338; --link: #66b3ff; color-scheme: dark; }
* { box-sizing: border-box; }
button, a { font: inherit; color: inherit; }
button { cursor: pointer; border: 0; background: none; }
:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.card, .chip { border: 1px solid var(--line); background: var(--bg); box-shadow: 0 6px 24px rgb(0 0 0 / .22); }
.chip { display: flex; align-items: center; gap: 8px; margin-left: auto; min-height: 44px; padding: 8px 16px; border-radius: 22px; font-weight: 600; text-align: left; }
.dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--tone); }
.card { width: 420px; max-width: 100%; max-height: min(70vh, 560px); display: flex; flex-direction: column; border-top: 4px solid var(--tone); border-radius: 8px; }
[data-tone="error"] { --tone: hsl(0 72% 50%); }
[data-tone="info"] { --tone: hsl(210 80% 45%); }
[data-tone="warning"] { --tone: hsl(40 90% 45%); }
header { display: flex; align-items: center; gap: 8px; padding: 8px 8px 0 16px; }
h2 { flex: 1; margin: 0; font-size: 17px; line-height: 1.3; }
header button { width: 44px; height: 44px; border-radius: 50%; font-size: 22px; line-height: 1; }
header button:hover, .chip:hover { background: var(--hover); }
.body { padding: 0 16px 16px; overflow: auto; }
p { margin: 8px 0; }
ul { margin: 0; padding: 0; list-style: none; }
li { padding: 10px 0; border-top: 1px solid var(--soft); overflow-wrap: anywhere; }
li strong, li span { display: block; }
.fix { font-weight: 600; }
a { display: inline-block; padding: 6px 0; color: var(--link); }
summary { cursor: pointer; padding: 10px 0; }
/* On phones the CMS has a bar at the bottom and its «New» button on the right. */
@media (max-width: 480px) { :host { left: 12px; right: 12px; bottom: 76px; max-width: none; pointer-events: none; } .card { width: 100%; pointer-events: auto; } .chip { margin: 0; max-width: calc(100% - 72px); pointer-events: auto; } }
`

const RECHECK_MS = 15_000
const SETTLE_MS = 45_000
const GIVE_UP_MS = 12 * 60_000
const KEY = 'solea-publish.dismissed'

function h (tag, props, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false))
  return node
}

function token () {
  try { return JSON.parse(localStorage.getItem('sveltia-cms.user') || 'null')?.token || '' } catch { return '' }
}

const dismissed = {
  get: () => { try { return localStorage.getItem(KEY) || '' } catch { return '' } },
  set: value => { try { localStorage.setItem(KEY, value) } catch {} }
}

let host, root, result, expanded, watching = null, timer = 0

// The same notices after another publication are not news.
const signature = data => JSON.stringify([data.state, data.fault, data.state === 'failed' || data.mirror ? data.sha : '', data.mirror, data.issues.map(issue => [issue.collection, issue.id, issue.field, issue.page, issue.text])])

const link = issue => issue.collection && issue.id ? `#/collections/${encodeURIComponent(issue.collection)}/entries/${issue.id.split('/').map(encodeURIComponent).join('/')}` : ''

const item = issue => h('li', {},
  h('strong', {}, issue.entry ? `${issue.kind ? `${issue.kind} ` : ''}«${issue.entry}»${issue.field ? `, ${T.field} «${issue.field}»` : ''}` : `${T.page} ${issue.page}`),
  h('span', {}, issue.text),
  h('span', { class: 'fix' }, issue.fix),
  link(issue) ? h('a', { href: link(issue), onclick: () => { expanded = false; render() } }, T.open) : null)

function view (data) {
  const people = (data.maintenance || []).join(', ')
  const said = data.notified ? T.notified(data.notified) : people ? T.tell(people) : ''
  if (data.state === 'failed' && data.fault === 'content') {
    const errors = data.issues.filter(issue => issue.level === 'error')
    return { tone: 'error', title: T.failed, chip: T.failedChip, open: true, body: [h('p', {}, T.failedIntro), h('ul', {}, errors.map(item)), h('p', {}, T.again)] }
  }
  if (data.state === 'failed') return { tone: 'info', title: T.system, chip: T.systemChip, open: true, body: [h('p', {}, T.systemIntro), said ? h('p', {}, said) : null] }
  if (data.state !== 'published' || (!data.issues.length && !data.mirror)) return null
  const own = data.issues.filter(issue => issue.own)
  const rest = data.issues.filter(issue => !issue.own)
  return {
    tone: 'warning',
    title: data.mirror ? T.mirrorTitle : T.warnings,
    chip: data.mirror ? T.mirrorChip : T.warningsChip(data.issues.length),
    open: own.some(issue => !issue.minor) || Boolean(data.mirror),
    body: [
      data.mirror ? h('p', {}, T.mirror) : h('p', {}, T.warningsIntro),
      own.length ? h('ul', {}, own.map(item)) : null,
      rest.length ? h('details', { open: !own.length }, h('summary', {}, T.others(rest.length)), h('ul', {}, rest.map(item))) : null
    ]
  }
}

function render () {
  // While there is a newer result on its way, Sveltia says so and the old one would confuse.
  const shown = result && result.pending !== true && !watching ? view(result) : null
  const hidden = shown && result.state !== 'failed' && dismissed.get() === signature(result)
  if (!shown || hidden) { host?.remove(); host = null; return }
  if (!host) {
    host = document.createElement('solea-publish')
    root = host.attachShadow({ mode: 'open' })
    document.body.append(host)
  }
  host.dataset.theme = document.documentElement.dataset.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  expanded ??= shown.open && dismissed.get() !== signature(result)
  const close = () => { dismissed.set(signature(result)); expanded = false; render() }
  root.replaceChildren(h('style', {}, STYLES), expanded
    ? h('section', { class: 'card', 'data-tone': shown.tone, role: shown.tone === 'error' ? 'alert' : 'status', 'aria-label': T.region },
      h('header', {}, h('h2', {}, shown.title), h('button', { type: 'button', 'aria-label': result.state === 'failed' ? T.minimize : T.close, onclick: close }, result.state === 'failed' ? '–' : '×')),
      h('div', { class: 'body' }, shown.body))
    : h('button', { type: 'button', class: 'chip', 'data-tone': shown.tone, 'aria-expanded': 'false', onclick: () => { expanded = true; render() } }, h('span', { class: 'dot' }), shown.chip))
}

async function read () {
  const credential = token()
  if (!credential) return null
  const response = await fetch('/api/publish/admin/status', { headers: { authorization: `GitHub ${credential}` }, cache: 'no-store' })
  if (!response.ok) throw Object.assign(new Error('publish_status'), { status: response.status })
  return response.json()
}

async function check () {
  clearTimeout(timer)
  let next = 0
  try {
    const data = await read()
    if (data) {
      const fresh = !result || signature(data) !== signature(result) || data.at !== result.at
      if (watching) {
        const age = Date.now() - watching.since
        // Without GitHub to ask (`pending` null), the wait ends when the result is another one.
        const done = data.pending === null ? data.at !== watching.at : data.pending === false && (age > SETTLE_MS || data.at !== watching.at)
        if (done || age > GIVE_UP_MS) watching = null
      }
      if (fresh) expanded = undefined
      result = data
      if (watching || data.pending) next = RECHECK_MS
    }
  } catch (error) {
    // Someone without permission has nothing to see here; anything else, another time.
    if (watching && ![401, 403].includes(error.status) && Date.now() - watching.since < GIVE_UP_MS) next = 2 * RECHECK_MS
    else watching = null
  }
  render()
  if (next) timer = setTimeout(check, next)
}

function watch () {
  watching = { since: Date.now(), at: result?.at }
  expanded = undefined
  render()
  clearTimeout(timer)
  timer = setTimeout(check, 5000)
}

// Saving is an event of the CMS; deleting and «Publish changes» are not, so they are seen in its
// own requests to GitHub.
const request = window.fetch
window.fetch = async function (...args) {
  const response = await request.apply(this, args)
  try {
    const url = String(args[0]?.url ?? args[0])
    const body = args[1]?.body
    if (response.ok && (/\/dispatches$/.test(url) || (/\/graphql$/.test(url) && typeof body === 'string' && body.includes('createCommitOnBranch')))) watch()
  } catch {}
  return response
}

function start () {
  try { window.CMS?.registerEventListener?.({ name: 'postSave', handler: watch }) } catch {}
  // Signing in happens in this page and gives no event.
  let last = ''
  const session = () => {
    const now = token()
    if (now === last) return
    last = now
    result = undefined
    watching = null
    if (now) check()
    else { clearTimeout(timer); render() }
  }
  session()
  setInterval(session, 3000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden && token() && !watching) check() })
}

if (document.readyState === 'complete') start()
else window.addEventListener('load', start, { once: true })
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render)
new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
})()
