// Who enters /admin/ on a site with `access`. Before Sveltia: without a session, to /admin/login/;
// with one of the site (`solea_…`), Sveltia talks to /api/cms/ and never sees a GitHub token; with
// one of GitHub, nothing changes. Loaded blocking: Sveltia reads CMS_MANUAL_INIT when it runs.
;(() => {
  const KEY = 'sveltia-cms.user'
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null } }
  const own = user => typeof user?.token === 'string' && user.token.startsWith('solea_')
  const signIn = () => {
    // Links in mails open an entry: it is opened after signing in.
    try { if (location.hash.length > 1) sessionStorage.setItem('solea.next', location.hash) } catch {}
    location.replace('/admin/login/')
  }
  let last = read()
  // Sveltia's own screen, with its GitHub button.
  const github = new URLSearchParams(location.search).has('github')
  if (last?.soleaRole === 'forms') return location.replace('/admin/forms/')
  if (!last?.token && !github) return signIn()
  if (own(last)) {
    window.CMS_MANUAL_INIT = true
    window.soleaCms = { backend: { api_root: `${location.origin}/api/cms`, base_url: location.origin, auth_endpoint: 'admin/login/', auth_methods: ['oauth'] } }
  }
  // The session ended (by time, or the person was removed): Sveltia would leave it stored and show
  // its own GitHub button. What was being written stays in the browser's copy of the CMS.
  const request = window.fetch
  window.fetch = async function (...args) {
    const response = await request.apply(this, args)
    try {
      if ([401, 403].includes(response.status) && own(last)) {
        const { pathname } = new URL(String(args[0]?.url ?? args[0]), location.href)
        if (response.status === 401 && pathname.startsWith('/api/cms/')) {
          localStorage.removeItem(KEY)
          check()
        } else if (pathname === '/api/cms/api/v3/user') {
          // They edited the site and now only attend its forms.
          localStorage.setItem(KEY, JSON.stringify({ ...last, soleaRole: 'forms' }))
          location.replace('/admin/forms/')
        }
      }
    } catch {}
    return response
  }
  // Signing out is the CMS removing its user.
  const check = () => {
    const now = read()
    if (last?.token && !now?.token) {
      if (own(last)) fetch('/api/access/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: last.token }), keepalive: true }).catch(() => {})
      last = null
      return signIn()
    }
    // Another way in from another tab: the CMS has to start again with its server.
    if (now?.token && own(now) !== own(last)) return location.reload()
    last = now
  }
  setInterval(check, 1000)
  window.addEventListener('storage', check)
})()
