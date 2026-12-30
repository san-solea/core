// Why a change saved in the CMS was not published, and what to improve in what was. Sveltia shows
// in its toolbar whether the site is being built, updated or failed; this only appears when there
// is something to explain, and never repeats that state.
// Same session as the panels: the one the CMS keeps in localStorage (same origin).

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
  waiting: 'Programada: todavía no está en la web', scheduled: 'Programada', soon: 'Hasta entonces no se verá en la web. Si ya estaba, deja de verse en cuanto termine de publicarse este cambio.', retiring: 'Se retirará sola', gone: 'Retirada de la web', dates: 'Con fecha',
  out: at => `Se publicará el ${at}.`, outChip: at => `Se publicará el ${at}`, hidden: 'Hasta entonces no se ve en la web.',
  off: at => `Se retirará el ${at}.`, offChip: at => `Se retirará el ${at}`, wasOff: at => `Se retiró el ${at}. Aquí se conserva.`,
  savedDates: 'Fecha guardada', offNow: 'Se retirará cuando termine de publicarse este cambio.',
  outNow: 'Se publicará cuando termine de publicarse este cambio.',
  outLate: at => `Tenía que publicarse el ${at}. La web se está actualizando; si tarda, lo reintenta sola.`, offLate: at => `Tenía que retirarse el ${at}. La web se está actualizando; si tarda, lo reintenta sola.`, late: 'Actualizando la web por fecha',
  unpublished: 'Está guardado sin publicar, así que la fecha aún no cuenta. Pulsa «Guardar y publicar» o «Publicar cambios».', unpublishedTitle: 'Guardado, sin programar todavía',
  datesChip: n => `${n} con fecha`,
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
  waiting: 'Scheduled: not on the site yet', scheduled: 'Scheduled', soon: 'Until then it will not be on the site. If it already was, it is taken off once this change is published.', retiring: 'It will be taken down', gone: 'Taken down', dates: 'With a date',
  out: at => `It will be published on ${at}.`, outChip: at => `To be published on ${at}`, hidden: 'Until then it is not on the site.',
  off: at => `It will be taken down on ${at}.`, offChip: at => `To be taken down on ${at}`, wasOff: at => `It was taken down on ${at}. It is kept here.`,
  savedDates: 'Date saved', offNow: 'It will be taken down once this change has been published.',
  outNow: 'It will go live once this change has been published.',
  outLate: at => `It had to be published on ${at}. The site is being updated; if it takes long, it tries again on its own.`, offLate: at => `It had to be taken down on ${at}. The site is being updated; if it takes long, it tries again on its own.`, late: 'Updating the site by date',
  unpublished: 'It is saved but not published, so the date does not count yet. Press “Save and Publish” or “Publish Changes”.', unpublishedTitle: 'Saved, not scheduled yet',
  datesChip: n => `${n} with a date`,
  others: n => `In other entries (${n})`, open: 'Open', field: 'field', page: 'Page', close: 'Close', minimize: 'Minimize', region: 'Publication result'
}
const T = (navigator.language || 'en').toLowerCase().startsWith('es') ? ES : EN

// Its own colours: the names of Sveltia's change between versions; only its theme is followed.
const STYLES = `
:host { all: initial; position: fixed; z-index: 1000; right: 16px; bottom: 16px; max-width: calc(100vw - 32px);
  --link: var(--sui-color-accent-text, light-dark(#1466b8, #3399ff)); color-scheme: light;
  font: var(--sui-font-size-md, 15px)/1.5 var(--sui-font-family-body, "Source Sans 3", system-ui, sans-serif); }
:host([data-theme="dark"]) { color-scheme: dark; }
* { box-sizing: border-box; }
button, a { font: inherit; color: inherit; }
button { cursor: pointer; border: 0; background: none; }
:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.card, .chip { color: var(--notice-text); background: var(--notice-bg); border: 1px solid var(--notice-border);
  box-shadow: 0 8px 16px var(--sui-popup-shadow-color, #0006); }
.chip { display: flex; align-items: center; gap: 8px; margin-inline-start: auto; min-height: 44px; padding: 8px 14px; border-radius: 999px; text-align: start; }
.card { width: 420px; max-width: 100%; max-height: min(70vh, 560px); display: flex; flex-direction: column; border-radius: var(--sui-control-md-border-radius, 4px); }
[data-tone="error"] { --notice-text: var(--sui-color-error-text, light-dark(#760a0a, #f58989));
  --notice-bg: var(--sui-color-error-background, light-dark(#f6d5d5, #240f0f));
  --notice-border: var(--sui-color-error-border, light-dark(#ca6868, #8f3232)); }
[data-tone="info"] { --notice-text: var(--sui-color-info-text, light-dark(#0a4076, #89bff5));
  --notice-bg: var(--sui-color-info-background, light-dark(#d5e6f6, #0f1a24));
  --notice-border: var(--sui-color-info-border, light-dark(#86add5, #32618f)); }
[data-tone="warning"] { --notice-text: var(--sui-color-warning-text, light-dark(#76520a, #f5d189));
  --notice-bg: var(--sui-color-warning-background, light-dark(#f6ebd5, #241d0f));
  --notice-border: var(--sui-color-warning-border, light-dark(#d5ba86, #8f7032)); }
.icon { flex: none; width: 1em; overflow: hidden; white-space: nowrap; direction: ltr;
  font: 400 24px/1 "Material Symbols Outlined"; font-feature-settings: "liga";
  font-variation-settings: "FILL" 0, "wght" 300, "GRAD" 0, "opsz" 24; user-select: none; }
header { display: flex; align-items: center; gap: 8px; padding-inline: 8px 4px; }
h2 { flex: 1; margin: 0; font: inherit; font-weight: 600; }
header button { flex: none; display: grid; place-items: center; width: 44px; height: 44px; border-radius: var(--sui-control-md-border-radius, 4px); }
header button:hover, .chip:hover { background: color-mix(in srgb, var(--notice-bg), var(--notice-text) 10%); }
.body { padding: 0 12px 12px; overflow: auto; overflow-wrap: anywhere; }
p { margin: 8px 0; }
ul { margin: 0; padding: 0; list-style: none; }
li { padding: 10px 0; border-top: 1px solid color-mix(in srgb, var(--notice-border), transparent 40%); }
li strong, li span { display: block; }
.fix { font-weight: 600; }
a { display: inline-block; padding: 6px 0; text-decoration: underline; }
summary { cursor: pointer; padding: 10px 0; }
/* On phones the CMS has a bar at the bottom and its «New» button on the right. */
@media (max-width: 480px) { :host { left: 12px; right: 12px; bottom: 76px; max-width: none; pointer-events: none; } .card { width: 100%; pointer-events: auto; } .chip { margin: 0; max-width: calc(100% - 72px); pointer-events: auto; } }
`

const RECHECK_MS = 15_000
const SETTLE_MS = 45_000
const GIVE_UP_MS = 12 * 60_000
const MAX_TIMEOUT_MS = 2 ** 31 - 1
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
// Dates of what has been saved since the site was built, by entry; the one just saved; and whether
// that save asked to publish.
const saved = new Map()
let last = '', skipped = false, savedCommit = '', shownKey = ''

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

// ---- Dates (`schedule` in astro.config.mjs) ----
const keyOf = item => `${item.collection}/${item.id}`
const dateText = (at, timeZone) => new Intl.DateTimeFormat(T === ES ? 'es' : 'en', { timeZone, day: 'numeric', month: 'long', ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' }).format(at)

// What there is to say of an entry with dates; null once it is out for good.
function datesOf (item) {
  const now = Date.now()
  const { publish, retire, unpublished } = item
  const say = at => dateText(at, item.timeZone)
  // Already in the site as it was built.
  const done = at => at <= item.built
  const name = h('strong', {}, `${item.kind ? `${item.kind} ` : ''}«${item.title}»`)
  const with_ = (title, chip, ...lines) => ({ title, chip, at: retire ?? publish, body: [name, ...(unpublished ? [T.unpublished] : lines).map(text => h('p', {}, text))] })
  const view = retire !== undefined && retire <= now
    ? done(retire) ? with_(T.gone, T.gone, T.wasOff(say(retire))) : item.fresh ? with_(T.savedDates, T.savedDates, T.offNow) : { ...with_(T.late, T.late, T.offLate(say(retire))), current: true }
    : publish !== undefined && publish > now
      ? { ...with_(item.fresh ? T.scheduled : T.waiting, T.outChip(say(publish)), T.out(say(publish)), item.fresh ? T.soon : T.hidden, ...(retire ? [T.off(say(retire))] : [])), at: publish, upcoming: true }
      : publish !== undefined && !done(publish)
        ? item.fresh ? with_(T.savedDates, T.savedDates, T.outNow) : { ...with_(T.late, T.late, T.outLate(say(publish))), current: true }
        : retire !== undefined ? { ...with_(T.retiring, T.offChip(say(retire)), T.off(say(retire))), upcoming: true } : null
  return view && { tone: 'info', ...view, ...(unpublished ? { title: T.unpublishedTitle, chip: T.unpublishedTitle } : {}) }
}

function datedItems () {
  const { built = 0, timeZone, items = [], included = [] } = result?.schedule ?? {}
  const all = new Map(items.map(item => [keyOf(item), { ...item, built, timeZone }]))
  for (const [key, item] of saved) {
    if (item.commit && included.includes(item.commit)) saved.delete(key)
    else all.set(key, { kind: all.get(key)?.kind, ...item, built: 0, fresh: true })
  }
  return all
}

const opened = () => {
  const [, collection, id] = /^#\/collections\/([^/?]+)\/entries\/([^?]+)/.exec(location.hash) ?? []
  try { return id ? `${decodeURIComponent(collection)}/${decodeURIComponent(id)}` : '' } catch { return '' }
}

const editing = () => /^#\/collections\/[^/]+\/(entries\/|new)/.test(location.hash)
const icon = name => h('span', { class: 'icon', 'aria-hidden': 'true' }, name)

// The entry that is open or just saved, or how many have a date.
function datesView () {
  const all = datedItems()
  const key = [last, opened()].find(key => key && all.has(key))
  const view = key && datesOf(all.get(key))
  if (view) return { ...view, key: `dates:${key}`, open: key === last, dates: true }
  // Writing another one: the count would only be in the way.
  if (editing()) return null
  const next = [...all.values()].map(item => ({ item, view: datesOf(item) })).filter(({ view }) => view?.upcoming || view?.current).sort((a, b) => a.view.at - b.view.at)
  if (!next.length) return null
  return {
    tone: 'info', key: 'dates', title: T.dates, chip: T.datesChip(next.length), dates: true,
    body: [h('ul', {}, next.map(({ item, view }) => h('li', {}, view.body, h('a', { href: link(item), onclick: () => { expanded = false; render() } }, T.open))))]
  }
}

function render () {
  // While there is a newer result on its way, Sveltia says so and the old one would confuse.
  const told = result && result.pending !== true && !watching ? view(result) : null
  const seen = told && result.state !== 'failed' && dismissed.get() === signature(result)
  const dates = datesView()
  // A failure first; then the entry in hand; the count of those with a date, only if there is nothing else.
  const shown = told && !seen && (result.state === 'failed' || !dates || dates.key === 'dates') ? told : dates
  if ((shown?.key ?? 'result') !== shownKey) { shownKey = shown?.key ?? 'result'; expanded = undefined }
  if (!shown) { host?.remove(); host = null; return }
  if (!host) {
    host = document.createElement('solea-publish')
    root = host.attachShadow({ mode: 'open' })
    document.body.append(host)
  }
  host.dataset.theme = document.documentElement.dataset.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  expanded ??= Boolean(shown.open) && (shown.dates || dismissed.get() !== signature(result))
  const close = () => {
    if (shown.dates) last = ''
    else dismissed.set(signature(result))
    expanded = false
    render()
    host?.shadowRoot.querySelector('.chip')?.focus()
  }
  const stays = shown.dates || result.state === 'failed'
  root.replaceChildren(h('style', {}, STYLES), expanded
    ? h('section', { class: 'card', 'data-tone': shown.tone, role: shown.tone === 'error' ? 'alert' : 'status', 'aria-label': T.region },
      h('header', {}, icon(shown.tone), h('h2', {}, shown.title), h('button', { type: 'button', 'aria-label': stays ? T.minimize : T.close, onclick: close }, icon(stays ? 'remove' : 'close'))),
      h('div', { class: 'body' }, shown.body))
    : h('button', { type: 'button', class: 'chip', 'data-tone': shown.tone, 'aria-expanded': 'false', onclick: () => { expanded = true; render(); root.querySelector('header button')?.focus() } }, icon(shown.tone), shown.chip))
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
  const plan = result?.schedule
  const boundary = plan && Math.min(...plan.items.flatMap(({ publish, retire }) => [publish, retire]).filter(at => at > plan.built))
  if (!next && Number.isFinite(boundary)) {
    const remaining = boundary - Date.now()
    next = remaining > 0 ? Math.min(MAX_TIMEOUT_MS, remaining + 100) : remaining > -GIVE_UP_MS ? 60_000 : 5 * 60_000
  }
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
    const saving = /\/graphql$/.test(url) && typeof body === 'string' && body.includes('createCommitOnBranch')
    if (saving && response.ok) {
      skipped = /\[skip ci\]/i.test(body)
      const payload = await response.clone().json().catch(() => null)
      savedCommit = payload?.data?.createCommitOnBranch?.commit?.oid || ''
    }
    // «Publicar cambios»: what was only saved counts from now on.
    else if (response.ok && /\/dispatches$/.test(url)) for (const item of saved.values()) item.unpublished = false
    if (response.ok && (/\/dispatches$/.test(url) || saving)) watch()
  } catch {}
  return response
}

function start () {
  try { window.CMS?.registerEventListener?.({ name: 'postSave', handler: watch }) } catch {}
  window.addEventListener('solea-dates', ({ detail }) => {
    const key = keyOf(detail)
    saved.set(key, { ...detail, commit: savedCommit, unpublished: skipped })
    last = key
    shownKey = ''
    render()
  })
  // After saving, the CMS goes back to the list: it is still said there, until another entry is opened.
  window.addEventListener('hashchange', () => { if (editing() && last !== opened()) last = ''; render() })
  // Signing in happens in this page and gives no event.
  let before = ''
  const session = () => {
    const now = token()
    if (now === before) return
    before = now
    result = undefined
    watching = null
    saved.clear()
    last = ''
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
