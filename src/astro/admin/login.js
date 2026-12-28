// /admin/login/: Google or a code by mail, for whoever has no GitHub account. It ends by leaving the
// session where Sveltia and the panels look for it.
;(() => {
const ES = {
  title: 'Entrar en el panel', google: 'Continuar con Google', or: 'o', email: 'Tu correo', send: 'Enviarme un código', sending: 'Un momento…',
  codeTitle: 'Escribe el código', sent: email => `Si ${email} tiene acceso, le llegará un código de 8 cifras en un minuto. Mira también en correo no deseado.`,
  code: 'Código', enter: 'Entrar', again: 'Enviar otro código', other: 'Usar otro correo', resent: 'Te hemos enviado otro código. Vale el último.', github: 'Entrar con GitHub',
  denied: 'Esa cuenta de Google no tiene acceso a este panel. Prueba con otra o pide que la añadan.', external: 'Esa dirección no la gestiona Google. Escríbela aquí y entra con el código que te enviamos.', cancelled: 'No has terminado de entrar con Google.',
  expired: 'Ha pasado demasiado tiempo. Vuelve a intentarlo.', failed: 'Google no ha respondido. Vuelve a intentarlo.', none: 'Ahora mismo solo se puede entrar con GitHub.', nobody: 'Ahora mismo no se puede entrar. Avisa a quien gestiona la web.',
  errors: { invalid_email: 'Ese correo no está bien escrito.', code_invalid: 'El código no es correcto o ha caducado.', rate_limited: 'Demasiados intentos. Prueba dentro de una hora o entra con Google.', mail_unconfigured: 'Esta web no puede enviar códigos ahora. Entra con Google.', session_expired: 'Ha pasado demasiado tiempo. Vuelve a intentarlo.' },
  error: 'No se ha podido conectar. Vuelve a intentarlo.'
}
const EN = {
  title: 'Sign in to the panel', google: 'Continue with Google', or: 'or', email: 'Your email', send: 'Send me a code', sending: 'One moment…',
  codeTitle: 'Type the code', sent: email => `If ${email} has access, an 8-digit code will arrive in a minute. Check the spam folder too.`,
  code: 'Code', enter: 'Sign in', again: 'Send another code', other: 'Use another email', resent: 'We have sent you another code. Use the last one.', github: 'Sign in with GitHub',
  denied: 'That Google account has no access to this panel. Try another one or ask to be added.', external: 'Google does not manage that address. Type it here and enter with the code we send you.', cancelled: 'You did not finish signing in with Google.',
  expired: 'It took too long. Please try again.', failed: 'Google did not answer. Please try again.', none: 'Right now you can only sign in with GitHub.', nobody: 'Nobody can sign in right now. Tell whoever manages the site.',
  errors: { invalid_email: 'That email is not valid.', code_invalid: 'The code is wrong or has expired.', rate_limited: 'Too many attempts. Try again in an hour or sign in with Google.', mail_unconfigured: 'This site cannot send codes right now. Sign in with Google.', session_expired: 'It took too long. Please try again.' },
  error: 'Could not connect. Please try again.'
}
const spanish = (navigator.language || 'en').toLowerCase().startsWith('es')
const T = spanish ? ES : EN
const KEY = 'sveltia-cms.user'
const main = document.getElementById('login')
const state = { options: null, step: 'start', email: '', id: '', busy: false, error: '', notice: '' }

function h (tag, props, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== undefined && value !== false && value !== null) node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false))
  return node
}

function googleLogo () {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 48 48')
  svg.setAttribute('aria-hidden', 'true')
  for (const [fill, d] of [
    ['#EA4335', 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'],
    ['#4285F4', 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'],
    ['#FBBC05', 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'],
    ['#34A853', 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z']
  ]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('fill', fill)
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

async function post (path, body) {
  const response = await fetch(`/api/access/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), cache: 'no-store' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(data.error || 'error'), { code: data.error })
  return data
}

// Runs one thing at a time and says what went wrong in the page.
async function run (task) {
  if (state.busy) return
  Object.assign(state, { busy: true, error: '', notice: '' })
  render()
  try {
    await task()
  } catch (error) {
    state.error = T.errors[error.code] || T.error
  }
  state.busy = false
  render()
}

function enter ({ token, email, name, role }) {
  // Sveltia asks for the rest of the profile with the token.
  localStorage.setItem(KEY, JSON.stringify({ backendName: 'github', token, login: email, name: name || email, email, ...(role === 'forms' ? { soleaRole: 'forms' } : {}) }))
  go(role)
}

function go (role) {
  let next = ''
  try { next = sessionStorage.getItem('solea.next') || ''; sessionStorage.removeItem('solea.next') } catch {}
  location.replace(role === 'forms' ? '/admin/forms/' : `/admin/${next.startsWith('#/') ? next : ''}`)
}

const askCode = async () => {
  state.id = (await post('code', { email: state.email, lang: spanish ? 'es' : 'en' })).id
  state.step = 'code'
}

function startView () {
  const { google, code } = state.options
  return [
    google ? h('button', { type: 'button', class: 'button', disabled: state.busy, onclick: () => run(async () => { location.assign((await post('google')).url); await new Promise(resolve => setTimeout(resolve, 5000)) }) }, googleLogo(), T.google) : null,
    google && code ? h('div', { class: 'login-or' }, T.or) : null,
    code ? h('form', { novalidate: true, onsubmit: event => { event.preventDefault(); state.email = event.currentTarget.elements.email.value.trim(); run(askCode) } },
      h('label', {}, T.email, h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 254, value: state.email })),
      h('button', { type: 'submit', class: 'button primary', disabled: state.busy }, state.busy ? T.sending : T.send)) : null,
    !google && !code ? h('p', {}, main.dataset.github ? T.none : T.nobody) : null,
    main.dataset.github ? h('a', { class: 'login-github', href: '/admin/?github' }, T.github) : null
  ]
}

function codeView () {
  return [
    h('p', {}, T.sent(state.email)),
    h('form', { novalidate: true, onsubmit: event => { event.preventDefault(); const code = event.currentTarget.elements.code.value; run(async () => enter(await post('verify', { id: state.id, code }))) } },
      h('label', {}, T.code, h('input', { class: 'input code', name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', required: true, maxlength: 12 })),
      h('button', { type: 'submit', class: 'button primary', disabled: state.busy }, state.busy ? T.sending : T.enter)),
    h('div', { class: 'login-links' },
      h('button', { type: 'button', class: 'plain', disabled: state.busy, onclick: () => run(async () => { await askCode(); state.notice = T.resent }) }, T.again),
      h('button', { type: 'button', class: 'plain', disabled: state.busy, onclick: () => { Object.assign(state, { step: 'start', error: '', notice: '' }); render() } }, T.other))
  ]
}

function render () {
  const typed = main.querySelector('.code')?.value
  main.replaceChildren(h('div', { class: 'login-card' },
    main.dataset.logo ? h('img', { class: 'login-logo', src: main.dataset.logo, alt: '', 'data-plate': main.dataset.plate }) : null,
    h('h1', {}, state.step === 'code' ? T.codeTitle : T.title),
    state.step === 'code' ? null : h('p', { class: 'muted' }, main.dataset.site),
    state.error ? h('p', { class: 'alert alert-error', role: 'alert' }, state.error) : null,
    state.notice ? h('p', { class: 'alert alert-info', role: 'status' }, state.notice) : null,
    state.step === 'code' ? codeView() : startView()))
  const field = main.querySelector('.code')
  if (field && typed && state.busy) field.value = typed
  if (!state.busy) (field ?? (state.email ? main.querySelector('.input') : null))?.focus()
}

async function start () {
  const theme = () => { document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' }
  theme()
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme)
  document.title = `${T.title} · ${document.title.split(' · ').slice(1).join(' · ')}`
  document.documentElement.lang = spanish ? 'es' : 'en'
  const result = location.hash.slice(1)
  if (result) history.replaceState(null, '', location.pathname)
  if (result === 'google') {
    try { return enter(await post('session')) } catch (error) { state.error = T.errors[error.code] || T.error }
  } else if (typeof T[result] === 'string' && ['denied', 'external', 'cancelled', 'expired', 'failed'].includes(result)) state.error = T[result]
  let user = null
  try { user = JSON.parse(localStorage.getItem(KEY) || 'null') } catch {}
  if (user?.token && !result) return go(user.soleaRole)
  try {
    state.options = await (await fetch('/api/access/options', { cache: 'no-store' })).json()
  } catch {
    state.options = {}
    state.error ||= T.error
  }
  render()
}

start()
})()
